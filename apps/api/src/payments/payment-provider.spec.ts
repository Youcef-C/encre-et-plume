import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { createPaymentProvider, stripeProvider, webOrigin } from './payment-provider';

const CHECKOUT = {
  subscriptionId: 'sub-1',
  tierId: 'tier-3',
  amountCents: 1200,
  label: 'Mécène (Lames de Brume)',
  successUrl: 'http://localhost:3000/soutenir/oeuvre/lames-de-brume?paiement=ok',
  cancelUrl: 'http://localhost:3000/soutenir/oeuvre/lames-de-brume?paiement=annule',
};

const DONATION = {
  donationId: 'don-1',
  amountCents: 2000,
  label: 'Soutien libre (Lames de Brume)',
  successUrl: 'http://localhost:3000/soutenir/oeuvre/lames-de-brume?don=ok',
  cancelUrl: 'http://localhost:3000/soutenir/oeuvre/lames-de-brume?don=annule',
};

describe('payment provider seam', () => {
  describe('without STRIPE_SECRET_KEY (dev, CI, e2e): the local fake', () => {
    const provider = createPaymentProvider({ WEB_ORIGIN: 'http://localhost:3000' });

    it('is flagged simulated', () => {
      expect(provider.simulated).toBe(true);
    });

    it('checkout is the local « paiement simulé » page, carrying same-site return paths only', async () => {
      const checkout = await provider.createSubscriptionCheckout(CHECKOUT);
      const url = new URL(checkout.url);
      expect(url.origin + url.pathname).toBe('http://localhost:3000/soutenir/paiement-simule');
      expect(checkout.sessionId).toMatch(/^cs_sim_[0-9a-f-]{36}$/);
      expect(url.searchParams.get('session')).toBe(checkout.sessionId);
      expect(url.searchParams.get('montant')).toBe('1200');
      expect(url.searchParams.get('libelle')).toBe('Mécène (Lames de Brume)');
      expect(url.searchParams.get('ok')).toBe('/soutenir/oeuvre/lames-de-brume?paiement=ok');
      expect(url.searchParams.get('annule')).toBe('/soutenir/oeuvre/lames-de-brume?paiement=annule');
    });

    it('MR-3: a one-off checkout is the same « paiement simulé » page, with its own session', async () => {
      const checkout = await provider.createDonationCheckout(DONATION);
      const url = new URL(checkout.url);
      expect(url.origin + url.pathname).toBe('http://localhost:3000/soutenir/paiement-simule');
      expect(checkout.sessionId).toMatch(/^cs_sim_[0-9a-f-]{36}$/);
      expect(url.searchParams.get('session')).toBe(checkout.sessionId);
      expect(url.searchParams.get('montant')).toBe('2000');
      expect(url.searchParams.get('libelle')).toBe('Soutien libre (Lames de Brume)');
      expect(url.searchParams.get('ok')).toBe('/soutenir/oeuvre/lames-de-brume?don=ok');
      expect(url.searchParams.get('annule')).toBe('/soutenir/oeuvre/lames-de-brume?don=annule');
      expect(url.searchParams.get('frequence')).toBe('unique'); // the page must not say « par mois »
      expect(new URL((await provider.createSubscriptionCheckout(CHECKOUT)).url).searchParams.has('frequence')).toBe(false);
    });

    it('signs events the way the webhook verifies them (same flow as Stripe)', () => {
      const payload = JSON.stringify({ id: 'evt_sim_1', type: 'invoice.paid', created: 1, data: { object: {} } });
      const event = provider.verifyEvent(Buffer.from(payload), provider.signEvent(payload));
      expect(event.id).toBe('evt_sim_1');
    });

    it('its signing secret is random per process: another instance\'s signature does not verify', () => {
      const payload = JSON.stringify({ id: 'evt_sim_1', type: 'invoice.paid', created: 1, data: { object: {} } });
      const other = createPaymentProvider({ WEB_ORIGIN: 'http://localhost:3000' });
      expect(() => provider.verifyEvent(Buffer.from(payload), other.signEvent(payload))).toThrow();
    });

    it('expiring a fake checkout is a no-op (the row\'s checkoutRef is what a simulated payment must match)', async () => {
      await expect(provider.expireCheckout('cs_sim_x')).resolves.toBeUndefined();
    });

    it('rejects a tampered payload or a missing signature', () => {
      const payload = JSON.stringify({ id: 'evt_sim_1', type: 'invoice.paid', created: 1, data: { object: {} } });
      const sig = provider.signEvent(payload);
      expect(() => provider.verifyEvent(Buffer.from(payload.replace('evt_sim_1', 'evt_forged')), sig)).toThrow();
      expect(() => provider.verifyEvent(Buffer.from(payload), undefined)).toThrow();
    });
  });

  it('production without a key never falls back to the fake: payments are unavailable', async () => {
    const provider = createPaymentProvider({ NODE_ENV: 'production' });
    expect(provider.simulated).toBe(false);
    await expect(provider.createSubscriptionCheckout(CHECKOUT)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(provider.createDonationCheckout(DONATION)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(() => provider.verifyEvent(Buffer.from('{}'), 't=1,v1=x')).toThrow();
  });

  it('a key without its webhook secret is a configuration error, refused at boot', () => {
    expect(() => createPaymentProvider({ STRIPE_SECRET_KEY: 'sk_test_1' })).toThrow(/STRIPE_WEBHOOK_SECRET/);
  });

  it('with a key: a hosted Stripe Checkout in subscription mode, monthly EUR, tagged with our subscription and tier ids', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
    const provider = stripeProvider({ checkout: { sessions: { create } } } as never, 'whsec_1');
    expect(provider.simulated).toBe(false);
    await expect(provider.createSubscriptionCheckout(CHECKOUT)).resolves.toEqual({
      url: 'https://checkout.stripe.com/c/pay/cs_test_1',
      sessionId: 'cs_test_1',
    });
    expect(create).toHaveBeenCalledWith({
      mode: 'subscription',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'eur',
            unit_amount: 1200,
            recurring: { interval: 'month' },
            product_data: { name: 'Mécène (Lames de Brume)' },
          },
        },
      ],
      client_reference_id: 'sub-1',
      subscription_data: { metadata: { subscriptionId: 'sub-1', tierId: 'tier-3' } },
      success_url: CHECKOUT.successUrl,
      cancel_url: CHECKOUT.cancelUrl,
    });
  });

  it('MR-3 with a key: a hosted Stripe Checkout in PAYMENT mode (one-off, EUR), tagged with our donation id', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'cs_test_2', url: 'https://checkout.stripe.com/c/pay/cs_test_2' });
    const provider = stripeProvider({ checkout: { sessions: { create } } } as never, 'whsec_1');
    await expect(provider.createDonationCheckout(DONATION)).resolves.toEqual({
      url: 'https://checkout.stripe.com/c/pay/cs_test_2',
      sessionId: 'cs_test_2',
    });
    expect(create).toHaveBeenCalledWith({
      mode: 'payment',
      line_items: [{ quantity: 1, price_data: { currency: 'eur', unit_amount: 2000, product_data: { name: 'Soutien libre (Lames de Brume)' } } }],
      client_reference_id: 'don-1',
      metadata: { donationId: 'don-1' },
      payment_intent_data: { metadata: { donationId: 'don-1' } },
      success_url: DONATION.successUrl,
      cancel_url: DONATION.cancelUrl,
    });
  });

  it('with a key: expiring a checkout closes an open session, ignores an expired one, refuses a paid one', async () => {
    const retrieve = jest.fn();
    const expire = jest.fn().mockResolvedValue({});
    const provider = stripeProvider({ checkout: { sessions: { retrieve, expire } } } as never, 'whsec_1');

    retrieve.mockResolvedValue({ status: 'open' });
    await provider.expireCheckout('cs_1');
    expect(expire).toHaveBeenCalledWith('cs_1');

    expire.mockClear();
    retrieve.mockResolvedValue({ status: 'expired' });
    await provider.expireCheckout('cs_1');
    expect(expire).not.toHaveBeenCalled();

    retrieve.mockResolvedValue({ status: 'complete' });
    await expect(provider.expireCheckout('cs_1')).rejects.toBeInstanceOf(ConflictException);
  });

  describe('MR-4 subscription changes', () => {
    const CHANGE = { providerRef: 'sub_stripe_1', subscriptionId: 'sub-1', tierId: 'tier-4', amountCents: 2500, label: 'Atelier (Lames de Brume)', prorate: true };

    it('the fake has no provider-side state: cancel, resume and change are no-ops (the row is the record)', async () => {
      const provider = createPaymentProvider({ WEB_ORIGIN: 'http://localhost:3000' });
      await expect(provider.cancelSubscription('sub_sim_1', { atPeriodEnd: true })).resolves.toBeUndefined();
      await expect(provider.resumeSubscription('sub_sim_1')).resolves.toBeUndefined();
      await expect(provider.changeSubscriptionTier(CHANGE)).resolves.toBeUndefined();
    });

    it('production without a key: unavailable (503), never the fake', async () => {
      const provider = createPaymentProvider({ NODE_ENV: 'production' });
      await expect(provider.cancelSubscription('sub_1', { atPeriodEnd: true })).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(provider.resumeSubscription('sub_1')).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(provider.changeSubscriptionTier(CHANGE)).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('with a key: cancel at the period end (access runs on), or now; resume undoes a cancel at the period end', async () => {
      const update = jest.fn().mockResolvedValue({});
      const cancel = jest.fn().mockResolvedValue({});
      const provider = stripeProvider({ subscriptions: { update, cancel } } as never, 'whsec_1');
      await provider.cancelSubscription('sub_stripe_1', { atPeriodEnd: true });
      expect(update).toHaveBeenCalledWith('sub_stripe_1', { cancel_at_period_end: true });
      expect(cancel).not.toHaveBeenCalled();
      await provider.cancelSubscription('sub_stripe_1', { atPeriodEnd: false });
      expect(cancel).toHaveBeenCalledWith('sub_stripe_1');
      await provider.resumeSubscription('sub_stripe_1');
      expect(update).toHaveBeenLastCalledWith('sub_stripe_1', { cancel_at_period_end: false });
    });

    it('with a key: a tier change swaps the price on the same item and product, retags the tier, renames the product', async () => {
      const retrieve = jest.fn().mockResolvedValue({ items: { data: [{ id: 'si_1', price: { product: 'prod_1' } }] } });
      const update = jest.fn().mockResolvedValue({});
      const products = { update: jest.fn().mockResolvedValue({}) };
      const provider = stripeProvider({ subscriptions: { retrieve, update }, products } as never, 'whsec_1');

      await provider.changeSubscriptionTier(CHANGE);
      expect(update).toHaveBeenCalledWith('sub_stripe_1', {
        items: [{ id: 'si_1', price_data: { currency: 'eur', product: 'prod_1', unit_amount: 2500, recurring: { interval: 'month' } } }],
        metadata: { subscriptionId: 'sub-1', tierId: 'tier-4' },
        // Upgrade: the difference for the rest of the paid period is invoiced and charged now, or nothing changes.
        proration_behavior: 'always_invoice',
        payment_behavior: 'error_if_incomplete',
      });
      expect(products.update).toHaveBeenCalledWith('prod_1', { name: 'Atelier (Lames de Brume)' });

      await provider.changeSubscriptionTier({ ...CHANGE, prorate: false });
      expect(update).toHaveBeenLastCalledWith('sub_stripe_1', expect.objectContaining({ proration_behavior: 'none' }));
    });

    it('with a key: a refused card leaves the subscription unchanged and answers a French 402', async () => {
      const retrieve = jest.fn().mockResolvedValue({ items: { data: [{ id: 'si_1', price: { product: { id: 'prod_1' } } }] } });
      const update = jest.fn().mockRejectedValue(Object.assign(new Error('Your card was declined.'), { type: 'StripeCardError' }));
      const products = { update: jest.fn() };
      const provider = stripeProvider({ subscriptions: { retrieve, update }, products } as never, 'whsec_1');
      await expect(provider.changeSubscriptionTier(CHANGE)).rejects.toMatchObject({
        status: 402,
        message: 'Le paiement du complément a été refusé : votre palier ne change pas.',
      });
      expect(products.update).not.toHaveBeenCalled();
    });
  });

  it('webOrigin takes the first configured web origin', () => {
    expect(webOrigin({ WEB_ORIGIN: 'https://encre.example, https://preview.example' })).toBe('https://encre.example');
    expect(webOrigin({})).toBe('http://localhost:3000');
  });
});
