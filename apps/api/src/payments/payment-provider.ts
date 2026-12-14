import { ConflictException, HttpException, HttpStatus, ServiceUnavailableException } from '@nestjs/common';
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
   * Upgrade: the difference for the rest of the paid period is invoiced and charged NOW (or nothing
   * changes: a refused card is a 402). Downgrade: no proration at all, the paid period is neither refunded
   * nor credited and the next renewal bills the new price.
   */
  prorate: boolean;
}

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
  /** MR-4: the tier change (see TierChangeInput.prorate); the upgrade's charge comes back as `invoice.paid`. */
  changeSubscriptionTier(input: TierChangeInput): Promise<void>;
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

export function stripeProvider(stripe: Stripe, webhookSecret: string): PaymentProvider {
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
      else await stripe.subscriptions.cancel(ref);
    },
    async resumeSubscription(ref) {
      await stripe.subscriptions.update(ref, { cancel_at_period_end: false });
    },
    async changeSubscriptionTier(i) {
      // Our checkouts hold one item, priced inline on a product of its own: swap the price on that item.
      const sub = await stripe.subscriptions.retrieve(i.providerRef);
      const item = sub.items.data[0];
      const product = typeof item.price.product === 'string' ? item.price.product : item.price.product.id;
      try {
        await stripe.subscriptions.update(i.providerRef, {
          items: [{ id: item.id, price_data: { currency: 'eur', product, unit_amount: i.amountCents, recurring: { interval: 'month' } } }],
          // Copied onto every later invoice: the next renewal (and this upgrade's charge) carry the new tier.
          metadata: { subscriptionId: i.subscriptionId, tierId: i.tierId },
          proration_behavior: i.prorate ? 'always_invoice' : 'none',
          payment_behavior: 'error_if_incomplete',
        });
      } catch (e) {
        if ((e as { type?: string }).type === 'StripeCardError') {
          throw new HttpException('Le paiement du complément a été refusé : votre palier ne change pas.', HttpStatus.PAYMENT_REQUIRED);
        }
        throw e;
      }
      await stripe.products.update(product, { name: i.label }); // the invoices name the tier now paid for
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
    // triggers is sent by SubscriptionsService (like paySimulated); the end of a period by the lapse job.
    cancelSubscription: async () => undefined,
    resumeSubscription: async () => undefined,
    changeSubscriptionTier: async () => undefined,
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
    return stripeProvider(new Stripe(key), secret);
  }
  return paymentsSimulated(env) ? simulatedProvider(env) : unavailableProvider();
}
