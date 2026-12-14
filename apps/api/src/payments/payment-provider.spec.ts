import { ConflictException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { SIMULATED_SCA_FROM_CENTS, createPaymentProvider, simulatedProration, stripeProvider, webOrigin } from './payment-provider';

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
    const NOW = 1_767_000_000;
    // 3 € → 12 €, half of a 30-day period left: (1200 - 300) / 2 = 450.
    const CHANGE = {
      providerRef: 'sub_stripe_1',
      subscriptionId: 'sub-1',
      tierId: 'tier-4',
      amountCents: 1200,
      label: 'Mécène (Lames de Brume)',
      prorate: true,
      prorationDate: NOW,
      currentAmountCents: 300,
      periodEnd: NOW + 15 * 24 * 3600,
      returnPath: '/mes-abonnements',
    };

    it('the fake: no provider-side state; it prices an upgrade pro rata and nothing else', async () => {
      const provider = createPaymentProvider({ WEB_ORIGIN: 'http://localhost:3000' });
      await expect(provider.cancelSubscription('sub_sim_1', { atPeriodEnd: true })).resolves.toBeUndefined();
      await expect(provider.resumeSubscription('sub_sim_1')).resolves.toBeUndefined();
      await expect(provider.previewTierChange(CHANGE)).resolves.toEqual({ amountDueCents: 450 });
      await expect(provider.previewTierChange({ ...CHANGE, prorate: false })).resolves.toEqual({ amountDueCents: 0 });
      await expect(provider.changeSubscriptionTier(CHANGE)).resolves.toEqual({ status: 'applied' });
      expect(simulatedProration({ ...CHANGE, prorationDate: CHANGE.periodEnd + 10 })).toBe(0);
    });

    it('the fake asks for « confirmation requise » from 30 € (DSP2): the « paiement simulé » page, a one-off, back to « Mes abonnements »', async () => {
      const provider = createPaymentProvider({ WEB_ORIGIN: 'http://localhost:3000' });
      // 3 € → 75 € with the whole month left: 72 €.
      const big = { ...CHANGE, amountCents: 7500, periodEnd: NOW + 30 * 24 * 3600 };
      expect(simulatedProration(big)).toBeGreaterThanOrEqual(SIMULATED_SCA_FROM_CENTS);
      const outcome = await provider.changeSubscriptionTier(big);
      expect(outcome.status).toBe('requires_confirmation');
      if (outcome.status !== 'requires_confirmation') return;
      const url = new URL(outcome.confirmUrl);
      expect(url.pathname).toBe('/soutenir/paiement-simule');
      expect(url.searchParams.get('session')).toBe(outcome.sessionId);
      expect(outcome.sessionId).toMatch(/^cs_sim_[0-9a-f-]{36}$/);
      expect(url.searchParams.get('montant')).toBe('7200');
      expect(url.searchParams.get('frequence')).toBe('unique');
      expect(url.searchParams.get('ok')).toBe('/mes-abonnements?palier=ok');
      expect(url.searchParams.get('annule')).toBe('/mes-abonnements?palier=annule');
    });

    it('production without a key: unavailable (503), never the fake', async () => {
      const provider = createPaymentProvider({ NODE_ENV: 'production' });
      await expect(provider.cancelSubscription('sub_1', { atPeriodEnd: true })).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(provider.resumeSubscription('sub_1')).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(provider.previewTierChange(CHANGE)).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(provider.changeSubscriptionTier(CHANGE)).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('with a key: cancel at the period end (access runs on), or now; resume undoes a cancel at the period end', async () => {
      const update = jest.fn().mockResolvedValue({});
      const cancel = jest.fn().mockResolvedValue({});
      const retrieve = jest.fn().mockResolvedValue({ status: 'active' });
      const provider = stripeProvider({ subscriptions: { update, cancel, retrieve } } as never, 'whsec_1');
      await provider.cancelSubscription('sub_stripe_1', { atPeriodEnd: true });
      expect(update).toHaveBeenCalledWith('sub_stripe_1', { cancel_at_period_end: true });
      expect(cancel).not.toHaveBeenCalled();
      await provider.cancelSubscription('sub_stripe_1', { atPeriodEnd: false });
      expect(cancel).toHaveBeenCalledWith('sub_stripe_1');
      await provider.resumeSubscription('sub_stripe_1');
      expect(update).toHaveBeenLastCalledWith('sub_stripe_1', { cancel_at_period_end: false });
    });

    it('an immediate cancel is idempotent: a subscription the provider already ended is left alone (a retried job)', async () => {
      const cancel = jest.fn().mockResolvedValue({});
      for (const status of ['canceled', 'incomplete_expired']) {
        const retrieve = jest.fn().mockResolvedValue({ status });
        await stripeProvider({ subscriptions: { cancel, retrieve } } as never, 'whsec_1').cancelSubscription('sub_stripe_1', { atPeriodEnd: false });
        expect(retrieve).toHaveBeenCalledWith('sub_stripe_1');
      }
      expect(cancel).not.toHaveBeenCalled();
    });

    const stripeMock = (updateResult: object = {}) => {
      const retrieve = jest.fn().mockResolvedValue({ items: { data: [{ id: 'si_1', price: { product: 'prod_1' } }] } });
      const update = jest.fn().mockResolvedValue(updateResult);
      const products = { update: jest.fn().mockResolvedValue({}) };
      const createPreview = jest.fn().mockResolvedValue({ amount_due: 451 });
      const provider = stripeProvider({ subscriptions: { retrieve, update }, products, invoices: { createPreview } } as never, 'whsec_1');
      return { provider, update, products, createPreview };
    };
    const PRICE = { currency: 'eur', product: 'prod_1', unit_amount: 1200, recurring: { interval: 'month' } };

    it('with a key: the preview is Stripe\'s own invoice preview at the SAME proration instant the change will use', async () => {
      const { provider, createPreview } = stripeMock();
      await expect(provider.previewTierChange(CHANGE)).resolves.toEqual({ amountDueCents: 451 });
      expect(createPreview).toHaveBeenCalledWith({
        subscription: 'sub_stripe_1',
        subscription_details: { items: [{ id: 'si_1', price_data: PRICE }], proration_behavior: 'always_invoice', proration_date: NOW },
      });
    });

    it('with a key: an upgrade tags the proration first, charges it pending-if-incomplete (DSP2), then retags the tier', async () => {
      const { provider, update, products } = stripeMock({ pending_update: null, latest_invoice: { id: 'in_1', hosted_invoice_url: 'https://invoice.stripe.com/i/1' } });
      await expect(provider.changeSubscriptionTier(CHANGE)).resolves.toEqual({ status: 'applied' });
      expect(update.mock.calls).toEqual([
        ['sub_stripe_1', { metadata: { upgradeTierId: 'tier-4' } }],
        [
          'sub_stripe_1',
          {
            items: [{ id: 'si_1', price_data: PRICE }],
            proration_behavior: 'always_invoice',
            proration_date: NOW,
            payment_behavior: 'pending_if_incomplete',
            expand: ['latest_invoice'],
          },
        ],
        ['sub_stripe_1', { metadata: { tierId: 'tier-4', upgradeTierId: '' } }],
      ]);
      expect(products.update).toHaveBeenCalledWith('prod_1', { name: 'Mécène (Lames de Brume)' });
    });

    it('with a key: the bank wants a confirmation (3DS): the change stays pending, the supporter goes to the hosted invoice', async () => {
      const { provider, update, products } = stripeMock({ pending_update: { expires_at: 1 }, latest_invoice: { id: 'in_2', hosted_invoice_url: 'https://invoice.stripe.com/i/2' } });
      await expect(provider.changeSubscriptionTier(CHANGE)).resolves.toEqual({
        status: 'requires_confirmation',
        confirmUrl: 'https://invoice.stripe.com/i/2',
        sessionId: 'in_2',
      });
      expect(update).toHaveBeenCalledTimes(2); // no retag before the payment is confirmed
      expect(products.update).not.toHaveBeenCalled();
    });

    it('with a key: a pending change without its confirmation page is never « applied »: a French 502, the tag kept', async () => {
      const { provider, update, products } = stripeMock({ pending_update: { expires_at: 1 }, latest_invoice: { id: 'in_3', hosted_invoice_url: null } });
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      await expect(provider.changeSubscriptionTier(CHANGE)).rejects.toMatchObject({ status: 502 });
      expect(update).toHaveBeenCalledTimes(2); // no retag: upgradeTierId stays on the subscription
      expect(products.update).not.toHaveBeenCalled();
      error.mockRestore();
    });

    it('with a key: a scheduled downgrade swaps the price for the next renewal, nothing charged', async () => {
      const { provider, update } = stripeMock();
      await provider.changeSubscriptionTier({ ...CHANGE, prorate: false });
      expect(update).toHaveBeenCalledWith('sub_stripe_1', {
        items: [{ id: 'si_1', price_data: PRICE }],
        metadata: { subscriptionId: 'sub-1', tierId: 'tier-4' },
        proration_behavior: 'none',
      });
    });

    it('with a key: renaming the product is cosmetic, its failure never fails a change that happened', async () => {
      const { provider, products } = stripeMock({ pending_update: null, latest_invoice: null });
      products.update.mockRejectedValue(new Error('rate limited'));
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await expect(provider.changeSubscriptionTier(CHANGE)).resolves.toEqual({ status: 'applied' });
      await expect(provider.changeSubscriptionTier({ ...CHANGE, prorate: false })).resolves.toEqual({ status: 'applied' });
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/prod_1 not renamed/));
      warn.mockRestore();
    });

    it('with a key: a refused card leaves the subscription unchanged and answers a French 402', async () => {
      const { provider, update, products } = stripeMock();
      update.mockResolvedValueOnce({}).mockRejectedValueOnce(Object.assign(new Error('Your card was declined.'), { type: 'StripeCardError' }));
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
