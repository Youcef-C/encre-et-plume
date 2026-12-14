import { BadGatewayException, ConflictException, HttpException, HttpStatus, Logger, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import Stripe from 'stripe';

/**
 * The ONE payments seam (MR-1, reused by MR-2..MR-7 and AD-12): no other code calls Stripe. Monthly
 * subscriptions (MR-1) and one-off donations (MR-3) are both hosted Checkout sessions.
 * - `STRIPE_SECRET_KEY` set → Stripe: hosted Checkout + signed webhooks.
 * - no key, not production (dev, CI, e2e) → a local fake walking the same flow: checkout is the web's
 *   « paiement simulé » page, whose confirm emits a SIGNED provider-shaped event into the real webhook
 *   path (store raw event → queue → worker money write in one transaction).
 * - no key in production → payments are unavailable; never the fake.
 * Card data never touches us: checkout is always the provider's page.
 */
export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

/** A verified provider event (Stripe's event envelope; the fake emits the same shape). */
export interface ProviderEvent {
  id: string;
  type: string;
  created: number; // unix seconds
  data: { object: Record<string, unknown> };
}

export interface CheckoutInput {
  subscriptionId: string;
  /** The tier THIS checkout pays for (copied onto every invoice: activation uses it, not the row's). */
  tierId: string;
  amountCents: number; // monthly, EUR
  label: string;
  successUrl: string;
  cancelUrl: string;
}

/** MR-3: a one-off payment (« Soutien libre »). */
export interface DonationCheckoutInput {
  donationId: string;
  amountCents: number; // EUR
  label: string;
  successUrl: string;
  cancelUrl: string;
}

/** MR-4: move a running subscription to another tier's monthly price. */
export interface TierChangeInput {
  providerRef: string; // the provider's subscription id
  subscriptionId: string;
  tierId: string;
  amountCents: number; // the new monthly price
  label: string;
  /**
   * Upgrade: the difference for the rest of the paid period is charged NOW (the bank may ask the supporter
   * to confirm: DSP2 strong authentication). Otherwise (a downgrade scheduled, or cancelled): nothing is
   * charged, the next renewal bills `amountCents`.
   */
  prorate: boolean;
  /** Unix seconds: the instant the proration is computed at, the one the supporter saw (preview). */
  prorationDate: number;
  /** The price paid for the current period and where it ends (the fake computes the proration from them). */
  currentAmountCents: number;
  periodEnd: number;
  /** Web path the provider's confirmation page sends the supporter back to. */
  returnPath: string;
}

/** An upgrade's charge went through, or the bank wants the supporter to confirm it on the provider's page. */
export type TierChangeOutcome = { status: 'applied' } | { status: 'requires_confirmation'; confirmUrl: string; sessionId: string };

/** The fake's proration (Stripe prorates the same way, to the second): the price difference over the rest of the period. */
export function simulatedProration(i: Pick<TierChangeInput, 'amountCents' | 'currentAmountCents' | 'periodEnd' | 'prorationDate'>): number {
  return Math.max(0, Math.round(((i.amountCents - i.currentAmountCents) * Math.max(0, i.periodEnd - i.prorationDate)) / (30 * 24 * 3600)));
}

/**
 * The fake's strong authentication: from 30 € the bank asks the supporter to confirm (the DSP2 low-value
 * exemption ends there), so the « confirmation requise » path is walkable without a card.
 */
export const SIMULATED_SCA_FROM_CENTS = 3000;

export interface PaymentProvider {
  /** The local fake: no money moves. */
  readonly simulated: boolean;
  /** Starts a monthly subscription checkout: the hosted page URL and the session id to expire it later. */
  createSubscriptionCheckout(input: CheckoutInput): Promise<{ url: string; sessionId: string }>;
  /** MR-3: starts a one-off payment checkout; the paid session comes back as `checkout.session.completed`. */
  createDonationCheckout(input: DonationCheckoutInput): Promise<{ url: string; sessionId: string }>;
  /**
   * Closes an open checkout session so it can no longer be paid (a reused pending row gets a fresh one).
   * Already expired: fine. Already PAID: a ConflictException, the payment is on its way.
   */
  expireCheckout(sessionId: string): Promise<void>;
  /** MR-4: stop renewing at the end of the paid period (access runs on), or end it now (nothing paid left). */
  cancelSubscription(providerRef: string, opts: { atPeriodEnd: boolean }): Promise<void>;
  /** MR-4: undo a cancel at the period end, while that period still runs. */
  resumeSubscription(providerRef: string): Promise<void>;
  /** MR-4: what a tier change charges now (an upgrade's proration at `prorationDate`; 0 otherwise). */
  previewTierChange(input: TierChangeInput): Promise<{ amountDueCents: number }>;
  /** MR-4: the tier change (see TierChangeInput.prorate); the upgrade's charge comes back as `invoice.paid`. */
  changeSubscriptionTier(input: TierChangeInput): Promise<TierChangeOutcome>;
  /** Verifies the provider signature over the raw body; throws when it does not match. */
  verifyEvent(rawBody: Buffer, signature: string | undefined): ProviderEvent;
  /** Fake only: signs a payload the way the provider does, so it can enter the real webhook path. */
  signEvent(payload: string): string;
}

type Env = Record<string, string | undefined>;

/** The browser origin the API serves (first of WEB_ORIGIN): return URLs are built from it, never from the client. */
export function webOrigin(env: Env = process.env): string {
  return (env['WEB_ORIGIN'] ?? 'http://localhost:3000').split(',')[0].trim();
}

const logger = new Logger('PaymentProvider');

export function stripeProvider(stripe: Stripe, webhookSecret: string): PaymentProvider {
  // Our checkouts hold one item, priced inline on a product of its own.
  const onlyItem = async (ref: string) => {
    const sub = await stripe.subscriptions.retrieve(ref);
    const item = sub.items.data[0];
    return { item: item.id, product: typeof item.price.product === 'string' ? item.price.product : item.price.product.id };
  };
  // The invoices name the tier paid for. Cosmetic: the change already happened, so a failure is logged, never an error.
  const renameBestEffort = (product: string, name: string) =>
    stripe.products.update(product, { name }).then(
      () => undefined,
      (e: Error) => logger.warn(`product ${product} not renamed after a tier change: ${e.message}`),
    );
  return {
    simulated: false,
    async createSubscriptionCheckout(i) {
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'eur',
              unit_amount: i.amountCents,
              recurring: { interval: 'month' },
              product_data: { name: i.label },
            },
          },
        ],
        client_reference_id: i.subscriptionId,
        // Copied onto every invoice as parent.subscription_details.metadata: how a paid invoice finds us,
        // and which tier it paid for.
        subscription_data: { metadata: { subscriptionId: i.subscriptionId, tierId: i.tierId } },
        success_url: i.successUrl,
        cancel_url: i.cancelUrl,
      });
      if (!session.url) throw new Error('Stripe returned a checkout session without a URL');
      return { url: session.url, sessionId: session.id };
    },
    async createDonationCheckout(i) {
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        line_items: [{ quantity: 1, price_data: { currency: 'eur', unit_amount: i.amountCents, product_data: { name: i.label } } }],
        client_reference_id: i.donationId,
        // On the session (how the completed event finds us) and on the payment (refunds, MR-7).
        metadata: { donationId: i.donationId },
        payment_intent_data: { metadata: { donationId: i.donationId } },
        success_url: i.successUrl,
        cancel_url: i.cancelUrl,
      });
      if (!session.url) throw new Error('Stripe returned a checkout session without a URL');
      return { url: session.url, sessionId: session.id };
    },
    async expireCheckout(sessionId) {
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.status === 'complete') throw paymentInFlight();
      if (session.status === 'open') await stripe.checkout.sessions.expire(sessionId);
    },
    async cancelSubscription(ref, { atPeriodEnd }) {
      if (atPeriodEnd) await stripe.subscriptions.update(ref, { cancel_at_period_end: true });
      // Idempotent (a retried job): one the provider already ended is left alone.
      else if (!['canceled', 'incomplete_expired'].includes((await stripe.subscriptions.retrieve(ref)).status)) await stripe.subscriptions.cancel(ref);
    },
    async resumeSubscription(ref) {
      await stripe.subscriptions.update(ref, { cancel_at_period_end: false });
    },
    async previewTierChange(i) {
      if (!i.prorate) return { amountDueCents: 0 };
      const { item, product } = await onlyItem(i.providerRef);
      const preview = await stripe.invoices.createPreview({
        subscription: i.providerRef,
        subscription_details: {
          items: [{ id: item, price_data: { currency: 'eur', product, unit_amount: i.amountCents, recurring: { interval: 'month' } } }],
          proration_behavior: 'always_invoice',
          proration_date: i.prorationDate,
        },
      });
      return { amountDueCents: preview.amount_due };
    },
    async changeSubscriptionTier(i) {
      const { item, product } = await onlyItem(i.providerRef);
      const price = { currency: 'eur', product, unit_amount: i.amountCents, recurring: { interval: 'month' as const } };
      if (!i.prorate) {
        // Nothing charged now; the next renewal bills the new price (the row moves its tier then).
        await stripe.subscriptions.update(i.providerRef, {
          items: [{ id: item, price_data: price }],
          metadata: { subscriptionId: i.subscriptionId, tierId: i.tierId },
          proration_behavior: 'none',
        });
        await renameBestEffort(product, i.label);
        return { status: 'applied' };
      }
      // A pending update takes no metadata: tag the proration's invoice FIRST (its subscription_details
      // snapshot the metadata), so its invoice.paid names the tier it paid for, now or after a confirmation.
      await stripe.subscriptions.update(i.providerRef, { metadata: { upgradeTierId: i.tierId } });
      let updated: Stripe.Subscription;
      try {
        updated = await stripe.subscriptions.update(i.providerRef, {
          items: [{ id: item, price_data: price }],
          proration_behavior: 'always_invoice',
          proration_date: i.prorationDate,
          // DSP2: a payment the bank wants confirmed leaves the change PENDING (applied once paid), never half done.
          payment_behavior: 'pending_if_incomplete',
          expand: ['latest_invoice'],
        });
      } catch (e) {
        if ((e as { type?: string }).type === 'StripeCardError') {
          throw new HttpException('Le paiement du complément a été refusé : votre palier ne change pas.', HttpStatus.PAYMENT_REQUIRED);
        }
        throw e;
      }
      const invoice = updated.latest_invoice as Stripe.Invoice | null;
      if (updated.pending_update) {
        // Pending = NOT applied: never report it as applied. Without the page to confirm it on, nothing can
        // go on (upgradeTierId stays: the invoice, if it is ever paid, still names its tier).
        if (!invoice?.hosted_invoice_url) {
          logger.error(`pending tier change on ${i.providerRef} without a confirmation page (invoice ${invoice?.id ?? 'none'})`);
          throw new BadGatewayException("La confirmation du paiement n'a pas pu démarrer. Réessayez dans un instant.");
        }
        return { status: 'requires_confirmation', confirmUrl: invoice.hosted_invoice_url, sessionId: invoice.id ?? '' };
      }
      // Applied: the tier the next renewals carry, best-effort (the worker keeps the row's tier anyway).
      await stripe.subscriptions
        .update(i.providerRef, { metadata: { tierId: i.tierId, upgradeTierId: '' } })
        .catch((e: Error) => logger.warn(`metadata of ${i.providerRef} not updated after a tier change: ${e.message}`));
      await renameBestEffort(product, i.label);
      return { status: 'applied' };
    },
    verifyEvent: (raw, sig) => stripe.webhooks.constructEvent(raw, sig ?? '', webhookSecret) as unknown as ProviderEvent,
    signEvent: () => {
      throw new Error('only the simulated provider signs events');
    },
  };
}

const paymentInFlight = () => new ConflictException('Un paiement est déjà en cours de confirmation pour ce soutien.');

function simulatedProvider(env: Env): PaymentProvider {
  // The fake reuses Stripe's own signing helpers (pure HMAC, no network), so the webhook's signature
  // check is byte-for-byte the real one. The secret is random per process: signing and verifying both
  // happen inside the one request that confirms a simulated payment, and nothing else can forge one.
  const secret = randomBytes(32).toString('hex');
  const stripe = new Stripe('sk_simulated_local');
  const pathOf = (url: string) => {
    const u = new URL(url);
    return u.pathname + u.search;
  };
  const checkout = async (i: { amountCents: number; label: string; successUrl: string; cancelUrl: string }, oneOff = false) => {
    const sessionId = `cs_sim_${randomUUID()}`;
    const q = new URLSearchParams({
      session: sessionId,
      montant: String(i.amountCents),
      libelle: i.label,
      ok: pathOf(i.successUrl),
      annule: pathOf(i.cancelUrl),
      ...(oneOff && { frequence: 'unique' }),
    });
    return { url: `${webOrigin(env)}/soutenir/paiement-simule?${q}`, sessionId };
  };
  return {
    simulated: true,
    createSubscriptionCheckout: (i) => checkout(i),
    createDonationCheckout: (i) => checkout(i, true),
    // Nothing to close here: the simulated confirm pays only the row's CURRENT checkoutRef, so replacing
    // it on the row is what retires the old « paiement simulé » page.
    expireCheckout: async () => undefined,
    // MR-4: the fake keeps no subscription of its own, the row is the record. The charge an upgrade
    // triggers is sent by SubscriptionsService (like paySimulated); renewals by the renewal job.
    cancelSubscription: async () => undefined,
    resumeSubscription: async () => undefined,
    previewTierChange: async (i) => ({ amountDueCents: i.prorate ? simulatedProration(i) : 0 }),
    async changeSubscriptionTier(i) {
      if (!i.prorate || simulatedProration(i) < SIMULATED_SCA_FROM_CENTS) return { status: 'applied' };
      const back = `${webOrigin(env)}${i.returnPath}`;
      const page = await checkout(
        { amountCents: simulatedProration(i), label: i.label, successUrl: `${back}?palier=ok`, cancelUrl: `${back}?palier=annule` },
        true,
      );
      return { status: 'requires_confirmation', confirmUrl: page.url, sessionId: page.sessionId };
    },
    verifyEvent: (raw, sig) => stripe.webhooks.constructEvent(raw, sig ?? '', secret) as unknown as ProviderEvent,
    signEvent: (payload) => stripe.webhooks.generateTestHeaderString({ payload, secret }),
  };
}

function unavailableProvider(): PaymentProvider {
  const off = (): never => {
    throw new ServiceUnavailableException('Le paiement en ligne est indisponible pour le moment.');
  };
  return {
    simulated: false,
    createSubscriptionCheckout: async () => off(),
    createDonationCheckout: async () => off(),
    expireCheckout: async () => off(),
    cancelSubscription: async () => off(),
    resumeSubscription: async () => off(),
    previewTierChange: async () => off(),
    changeSubscriptionTier: async () => off(),
    verifyEvent: off,
    signEvent: off,
  };
}

/** The local fake is in use: no key, and never in production. */
export const paymentsSimulated = (env: Env = process.env) => !env['STRIPE_SECRET_KEY'] && env['NODE_ENV'] !== 'production';

export function createPaymentProvider(env: Env = process.env): PaymentProvider {
  const key = env['STRIPE_SECRET_KEY'];
  if (key) {
    const secret = env['STRIPE_WEBHOOK_SECRET'];
    if (!secret) throw new Error('STRIPE_WEBHOOK_SECRET is required when STRIPE_SECRET_KEY is set');
    // A bounded call: a provider brownout fails a request in ~30 s instead of the SDK's 80 s default x 2 retries.
    return stripeProvider(new Stripe(key, { timeout: 15_000, maxNetworkRetries: 1 }), secret);
  }
  return paymentsSimulated(env) ? simulatedProvider(env) : unavailableProvider();
}
