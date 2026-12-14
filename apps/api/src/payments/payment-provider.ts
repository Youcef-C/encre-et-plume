import { ServiceUnavailableException } from '@nestjs/common';
import Stripe from 'stripe';

/**
 * The ONE payments seam (MR-1, reused by MR-2..MR-7 and AD-12): no other code calls Stripe.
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
  amountCents: number; // monthly, EUR
  label: string;
  successUrl: string;
  cancelUrl: string;
}

export interface PaymentProvider {
  /** The local fake: no money moves. */
  readonly simulated: boolean;
  /** Starts a monthly subscription checkout; resolves to the hosted page URL. */
  createSubscriptionCheckout(input: CheckoutInput): Promise<string>;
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
        // Copied onto every invoice as parent.subscription_details.metadata: how a paid invoice finds us.
        subscription_data: { metadata: { subscriptionId: i.subscriptionId } },
        success_url: i.successUrl,
        cancel_url: i.cancelUrl,
      });
      if (!session.url) throw new Error('Stripe returned a checkout session without a URL');
      return session.url;
    },
    verifyEvent: (raw, sig) => stripe.webhooks.constructEvent(raw, sig ?? '', webhookSecret) as unknown as ProviderEvent,
    signEvent: () => {
      throw new Error('only the simulated provider signs events');
    },
  };
}

// ponytail: the fake reuses Stripe's own signing helpers (pure HMAC, no network) with a local secret,
// so the signature check the webhook runs is byte-for-byte the real one.
const SIMULATED_SECRET = 'whsec_simulated_local';

function simulatedProvider(env: Env): PaymentProvider {
  const stripe = new Stripe('sk_simulated_local');
  const pathOf = (url: string) => {
    const u = new URL(url);
    return u.pathname + u.search;
  };
  return {
    simulated: true,
    async createSubscriptionCheckout(i) {
      const q = new URLSearchParams({
        session: i.subscriptionId,
        montant: String(i.amountCents),
        libelle: i.label,
        ok: pathOf(i.successUrl),
        annule: pathOf(i.cancelUrl),
      });
      return `${webOrigin(env)}/soutenir/paiement-simule?${q}`;
    },
    verifyEvent: (raw, sig) => stripe.webhooks.constructEvent(raw, sig ?? '', SIMULATED_SECRET) as unknown as ProviderEvent,
    signEvent: (payload) => stripe.webhooks.generateTestHeaderString({ payload, secret: SIMULATED_SECRET }),
  };
}

function unavailableProvider(): PaymentProvider {
  const off = (): never => {
    throw new ServiceUnavailableException('Le paiement en ligne est indisponible pour le moment.');
  };
  return { simulated: false, createSubscriptionCheckout: async () => off(), verifyEvent: off, signEvent: off };
}

export function createPaymentProvider(env: Env = process.env): PaymentProvider {
  const key = env['STRIPE_SECRET_KEY'];
  if (key) {
    const secret = env['STRIPE_WEBHOOK_SECRET'];
    if (!secret) throw new Error('STRIPE_WEBHOOK_SECRET is required when STRIPE_SECRET_KEY is set');
    return stripeProvider(new Stripe(key), secret);
  }
  return env['NODE_ENV'] === 'production' ? unavailableProvider() : simulatedProvider(env);
}
