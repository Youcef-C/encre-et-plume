import { BadGatewayException, BadRequestException, ConflictException, HttpException, HttpStatus, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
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

/** MR-6: the creator's payout account at the provider, holding the bank account its payouts go to. */
export interface PayoutAccountInput {
  accountId: string;
  /** The account already opened for this creator (a new IBAN replaces its bank account), or null. */
  accountRef: string | null;
  /** Normalised (no spaces, upper case), checksum already checked. */
  iban: string;
  /** Web URL the provider's identity check returns to. */
  returnUrl: string;
}
export interface PayoutAccount {
  accountRef: string;
  /** The provider can pay it (identity and bank account checked). */
  verified: boolean;
}
/** MR-6 reconciliation: one money movement as the provider recorded it. */
export interface ProviderMoney {
  ref: string;
  amountCents: number;
  at: Date;
}

/** MR-6: the provider will never pay this payout (no payout account, or one it refuses): final, not retried. */
export class PayoutRejectedError extends Error {}

/** MR-7: one refund, once per `refundId` whatever the retries. */
export interface RefundInput {
  refundId: string;
  /** The ledger's key of the charge: a subscription invoice, or a donation's payment. */
  paymentRef: string;
  /** The provider payment behind it, when already known. */
  paymentIntentRef: string | null;
  amountCents: number;
}
export interface ProviderRefund {
  ref: string;
  /** pending: some payment methods refund later (the provider's `refund.updated` event settles it). */
  status: 'succeeded' | 'pending' | 'failed';
  paymentIntentRef: string | null;
}
/** MR-7: the provider will not refund it (already refunded, a disputed charge, nothing to refund): final, not retried. */
export class RefundRejectedError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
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
  /** MR-4: what a tier change charges now (an upgrade's proration at `prorationDate`; 0 otherwise). */
  previewTierChange(input: TierChangeInput): Promise<{ amountDueCents: number }>;
  /** MR-4: the tier change (see TierChangeInput.prorate); the upgrade's charge comes back as `invoice.paid`. */
  changeSubscriptionTier(input: TierChangeInput): Promise<TierChangeOutcome>;
  /** MR-4 × MR-6: the tier the subscription's next invoices pay for, once an upgrade was paid (the upgrade tag cleared). */
  retagTier(providerRef: string, subscriptionId: string, tierId: string): Promise<void>;
  /**
   * MR-6: opens the creator's payout account, or gives an existing one a new bank account. A bank account the
   * provider refuses is a French 400 (its message, which may repeat personal data, is never logged).
   */
  savePayoutAccount(input: PayoutAccountInput): Promise<PayoutAccount>;
  /** MR-6: the identity check page of a payout account not verified yet (null: nothing to check). A provider write: on request only. */
  payoutAccountLink(accountRef: string, returnUrl: string): Promise<string | null>;
  /**
   * MR-6: moves `amountCents` to the payout account, ONCE per payout id whatever the retries. Throws
   * PayoutRejectedError when the provider will never pay it; any other error is worth retrying.
   */
  payOut(input: { payoutId: string; accountRef: string | null; amountCents: number }): Promise<{ ref: string }>;
  /**
   * MR-7: refunds `amountCents` of a charge, ONCE per refund id (its idempotency key, and the refund found again by its
   * metadata after the provider's 24 h window). Throws RefundRejectedError when the provider never will.
   */
  refund(input: RefundInput): Promise<ProviderRefund>;
  /** MR-7: the provider payment behind a subscription invoice (recorded with its charge); null with the fake, or none paid. */
  invoicePaymentIntent(invoiceId: string): Promise<string | null>;
  /** MR-7: the subscription invoice a provider payment paid (an older charge's refund or dispute); null when none, or the fake. */
  paymentIntentInvoice(paymentIntentId: string): Promise<string | null>;
  /** MR-6 reconciliation: the tier a provider subscription is tagged with (metadata.tierId); null with the fake. */
  subscriptionTierTag(providerRef: string): Promise<string | null>;
  /**
   * MR-6 reconciliation: the money that reached (or left) our balance in [from, to), by balance transaction: our
   * charges keyed as the ledger keys them (a subscription invoice, a donation's payment), our payout transfers, and
   * (MR-7) the refunds and dispute movements on charges of ours, by their own id, whoever made them (ours, or one at the
   * provider's dashboard).
   * Null: the fake keeps no ledger of its own.
   */
  moneyBetween(
    from: Date,
    to: Date,
  ): Promise<{
    charges: ProviderMoney[];
    transfers: (ProviderMoney & { payoutId: string | null })[];
    refunds: ProviderMoney[];
    /** A dispute's movement: negative when withdrawn (held), positive when reinstated (won). */
    disputes: ProviderMoney[];
  } | null>;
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

const idOf = (x: string | { id?: string } | null | undefined) => (typeof x === 'string' ? x : (x?.id ?? null));

export function stripeProvider(stripe: Stripe, webhookSecret: string, connectSecret?: string): PaymentProvider {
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
  const onboardingLink = async (account: string, returnUrl: string) =>
    (await stripe.accountLinks.create({ account, type: 'account_onboarding', refresh_url: returnUrl, return_url: returnUrl })).url;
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
    async retagTier(ref, subscriptionId, tierId) {
      await stripe.subscriptions.update(ref, { metadata: { subscriptionId, tierId, upgradeTierId: '' } });
    },
    // MR-6: a Connect « custom » account per creator (country FR: the platform's market), the IBAN as its EUR
    // bank account; the provider runs the identity check on its own page and pays the bank automatically.
    async savePayoutAccount(i) {
      const bank = { object: 'bank_account' as const, country: i.iban.slice(0, 2), currency: 'eur', account_number: i.iban };
      let account: Stripe.Account;
      try {
        if (i.accountRef) {
          await stripe.accounts.createExternalAccount(i.accountRef, { external_account: bank, default_for_currency: true });
          account = await stripe.accounts.retrieve(i.accountRef);
        } else {
          // Created once per creator and IBAN: a retry after a lost answer finds the same account (no orphan). The
          // key carries a digest of the IBAN, never the IBAN.
          const digest = createHash('sha256').update(i.iban).digest('hex').slice(0, 16);
          account = await stripe.accounts.create(
            {
              type: 'custom',
              country: 'FR',
              business_type: 'individual',
              capabilities: { transfers: { requested: true } },
              external_account: bank,
              metadata: { accountId: i.accountId },
            },
            { idempotencyKey: `payout-account-${i.accountId}-${digest}` },
          );
        }
      } catch (e) {
        if (!(e instanceof Stripe.errors.StripeInvalidRequestError)) throw e;
        logger.warn(`payout account refused by the provider: code=${e.code ?? 'unknown'} param=${e.param ?? 'none'}`);
        throw new BadRequestException("Notre prestataire de paiement refuse ce compte bancaire : vérifiez l'IBAN ou utilisez un autre compte.");
      }
      return { accountRef: account.id, verified: !!account.payouts_enabled };
    },
    payoutAccountLink: onboardingLink,
    async payOut({ payoutId, accountRef, amountCents }) {
      if (!accountRef) throw new PayoutRejectedError(`payout ${payoutId} has no payout account`);
      // The transfer group is the payout id: a retry after Stripe's 24 h idempotency window still finds it.
      const existing = (await stripe.transfers.list({ transfer_group: payoutId, limit: 1 })).data[0];
      if (existing) return { ref: existing.id };
      try {
        const t = await stripe.transfers.create(
          { amount: amountCents, currency: 'eur', destination: accountRef, transfer_group: payoutId, metadata: { payoutId } },
          { idempotencyKey: `payout-${payoutId}` },
        );
        return { ref: t.id };
      } catch (e) {
        // Refused for good (no transfers capability, a closed account): nothing moved. Anything else is retried,
        // including money not available yet, a rate limit or a lock (fix round 1).
        const retryable = ['balance_insufficient', 'lock_timeout', 'rate_limit', 'idempotency_key_in_use'].includes((e as { code?: string }).code ?? '');
        if (!retryable && (e instanceof Stripe.errors.StripeInvalidRequestError || e instanceof Stripe.errors.StripePermissionError)) {
          throw new PayoutRejectedError(`payout ${payoutId} refused by the provider: ${e.message}`);
        }
        throw e;
      }
    },
    async refund(i) {
      let pi = i.paymentIntentRef ?? (i.paymentRef.startsWith('pi_') ? i.paymentRef : null);
      if (!pi && i.paymentRef.startsWith('in_')) {
        pi = idOf((await stripe.invoicePayments.list({ invoice: i.paymentRef, status: 'paid', limit: 1 })).data[0]?.payment?.payment_intent);
      } else if (!pi && i.paymentRef.startsWith('cs_')) {
        pi = idOf((await stripe.checkout.sessions.retrieve(i.paymentRef)).payment_intent);
      }
      if (!pi) throw new RefundRejectedError(`charge ${i.paymentRef} has no provider payment to refund`, 'no_payment');
      const state = (r: Stripe.Refund): ProviderRefund['status'] =>
        r.status === 'succeeded' ? 'succeeded' : r.status === 'failed' || r.status === 'canceled' ? 'failed' : 'pending';
      // Past the provider's 24 h idempotency window, a retry still finds the refund it made.
      const existing = (await stripe.refunds.list({ payment_intent: pi, limit: 100 })).data.find((r) => r.metadata?.['refundId'] === i.refundId);
      if (existing) return { ref: existing.id, status: state(existing), paymentIntentRef: pi };
      try {
        const r = await stripe.refunds.create({ payment_intent: pi, amount: i.amountCents, metadata: { refundId: i.refundId } }, { idempotencyKey: `refund-${i.refundId}` });
        return { ref: r.id, status: state(r), paymentIntentRef: pi };
      } catch (e) {
        // Refused for good (already refunded, more than is left, a disputed charge). A lock or a rate limit is retried.
        const retryable = ['lock_timeout', 'rate_limit', 'idempotency_key_in_use'].includes((e as { code?: string }).code ?? '');
        if (!retryable && e instanceof Stripe.errors.StripeInvalidRequestError) throw new RefundRejectedError(`refund ${i.refundId} refused by the provider`, e.code ?? 'invalid_request');
        throw e;
      }
    },
    async invoicePaymentIntent(invoice) {
      return idOf((await stripe.invoicePayments.list({ invoice, status: 'paid', limit: 1 })).data[0]?.payment?.payment_intent);
    },
    async paymentIntentInvoice(paymentIntent) {
      return idOf((await stripe.invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: paymentIntent }, limit: 1 })).data[0]?.invoice);
    },
    async moneyBetween(from, to) {
      const created = { gte: Math.floor(from.getTime() / 1000), lt: Math.floor(to.getTime() / 1000) };
      // An invoice or a checkout precedes its money: which payment intents are ours is looked up two days back.
      const before = { gte: created.gte - 2 * 86_400, lt: created.lt };
      const at = (s: number) => new Date(s * 1000);
      const ours = new Map<string, string>(); // payment intent → the ledger's key (the invoice, or the payment itself)
      for await (const ip of stripe.invoicePayments.list({ created: before, status: 'paid', limit: 100, expand: ['data.invoice'] })) {
        const inv = ip.invoice as Stripe.Invoice;
        const pi = idOf(ip.payment?.payment_intent);
        if (pi && inv.id && inv.parent?.subscription_details?.metadata?.['subscriptionId']) ours.set(pi, inv.id);
      }
      for await (const cs of stripe.checkout.sessions.list({ created: before, limit: 100 })) {
        const pi = idOf(cs.payment_intent);
        if (pi && cs.mode === 'payment' && cs.metadata?.['donationId'] && cs.payment_status === 'paid') ours.set(pi, pi);
      }
      // A refund or a dispute can come long after its charge: an older payment is ours when it paid one of our
      // subscription invoices or carries a donation of ours (one lookup per payment, remembered for the run).
      const known = new Map<string, boolean>();
      const isOurs = async (pi: string | null): Promise<boolean> => {
        if (!pi) return false;
        if (ours.has(pi)) return true;
        if (!known.has(pi)) {
          const inv = (await stripe.invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: pi }, limit: 1, expand: ['data.invoice'] })).data[0]
            ?.invoice as Stripe.Invoice | undefined;
          known.set(pi, !!inv?.parent?.subscription_details?.metadata?.['subscriptionId'] || !!(await stripe.paymentIntents.retrieve(pi)).metadata?.['donationId']);
        }
        return known.get(pi)!;
      };
      const charges: ProviderMoney[] = [];
      const transfers: (ProviderMoney & { payoutId: string | null })[] = [];
      const refunds: ProviderMoney[] = [];
      const disputes: ProviderMoney[] = [];
      for await (const bt of stripe.balanceTransactions.list({ created, limit: 100, expand: ['data.source'] })) {
        if (bt.type === 'charge' || bt.type === 'payment') {
          const ref = ours.get(idOf((bt.source as Stripe.Charge | null)?.payment_intent) ?? '');
          if (ref) charges.push({ ref, amountCents: bt.amount, at: at(bt.created) });
        } else if (bt.type === 'transfer') {
          const t = bt.source as Stripe.Transfer;
          transfers.push({ ref: t.id, amountCents: t.amount, at: at(bt.created), payoutId: t.metadata?.['payoutId'] ?? null });
        } else if (bt.type === 'refund' || bt.type === 'payment_refund') {
          const r = bt.source as Stripe.Refund;
          if (r.metadata?.['refundId'] || (await isOurs(idOf(r.payment_intent)))) refunds.push({ ref: r.id, amountCents: r.amount, at: at(bt.created) });
        } else if (bt.type === 'adjustment' && (bt.source as { object?: string } | null)?.object === 'dispute') {
          const d = bt.source as Stripe.Dispute;
          if (await isOurs(idOf(d.payment_intent))) disputes.push({ ref: d.id, amountCents: bt.amount, at: at(bt.created) });
        }
      }
      return { charges, transfers, refunds, disputes };
    },
    async subscriptionTierTag(ref) {
      return (await stripe.subscriptions.retrieve(ref)).metadata?.['tierId'] ?? null;
    },
    // Payout accounts' events (Connect) come signed with their own endpoint secret.
    verifyEvent: (raw, sig) => {
      try {
        return stripe.webhooks.constructEvent(raw, sig ?? '', webhookSecret) as unknown as ProviderEvent;
      } catch (e) {
        if (!connectSecret) throw e;
        return stripe.webhooks.constructEvent(raw, sig ?? '', connectSecret) as unknown as ProviderEvent;
      }
    },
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
    retagTier: async () => undefined,
    // MR-6: no identity check and no bank here: the account is verified at once, and a payout is paid at once.
    savePayoutAccount: async (i) => ({ accountRef: i.accountRef ?? `acct_sim_${randomUUID()}`, verified: true }),
    payoutAccountLink: async () => null,
    payOut: async ({ payoutId }) => ({ ref: `tr_sim_${payoutId}` }),
    // MR-7: no card to credit: refunded at once.
    refund: async (i) => ({ ref: `re_sim_${i.refundId}`, status: 'succeeded', paymentIntentRef: i.paymentIntentRef }),
    invoicePaymentIntent: async () => null,
    paymentIntentInvoice: async () => null,
    moneyBetween: async () => null,
    subscriptionTierTag: async () => null,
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
    retagTier: async () => off(),
    savePayoutAccount: async () => off(),
    payoutAccountLink: async () => off(),
    payOut: async () => off(),
    refund: async () => off(),
    invoicePaymentIntent: async () => off(),
    paymentIntentInvoice: async () => off(),
    moneyBetween: async () => off(),
    subscriptionTierTag: async () => off(),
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
    // MR-6: payout accounts' (Connect) events may arrive on their own endpoint, with its own secret.
    return stripeProvider(new Stripe(key, { timeout: 15_000, maxNetworkRetries: 1 }), secret, env['STRIPE_CONNECT_WEBHOOK_SECRET']);
  }
  return paymentsSimulated(env) ? simulatedProvider(env) : unavailableProvider();
}
