import { ConflictException, Logger, ServiceUnavailableException } from '@nestjs/common';
import Stripe from 'stripe';
import { PayoutRejectedError, RefundRejectedError, SIMULATED_SCA_FROM_CENTS, createPaymentProvider, simulatedProration, stripeProvider, webOrigin } from './payment-provider';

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

  describe('MR-6 payouts: a payout account holding the bank account, a transfer per payout', () => {
    const IBAN = 'FR7630006000011234567890189';
    const SAVE = { accountId: 'acc-1', accountRef: null, iban: IBAN, returnUrl: 'http://localhost:3000/revenus/versements' };

    it('the fake: an account at once, verified; a payout is a transfer marked paid; no ledger of its own to reconcile', async () => {
      const fake = createPaymentProvider({ WEB_ORIGIN: 'http://localhost:3000' });
      const saved = await fake.savePayoutAccount(SAVE);
      expect(saved).toEqual({ accountRef: expect.stringMatching(/^acct_sim_/), verified: true });
      // A new IBAN on an existing account keeps the account.
      await expect(fake.savePayoutAccount({ ...SAVE, accountRef: saved.accountRef })).resolves.toMatchObject({ accountRef: saved.accountRef });
      await expect(fake.payOut({ payoutId: 'po-1', accountRef: saved.accountRef, amountCents: 905 })).resolves.toEqual({ ref: 'tr_sim_po-1' });
      await expect(fake.moneyBetween(new Date(0), new Date())).resolves.toBeNull();
      await expect(fake.payoutAccountLink('acct_sim_1', SAVE.returnUrl)).resolves.toBeNull();
      await expect(fake.retagTier('sub_1', 'sub-1', 'tier-4')).resolves.toBeUndefined();
    });

    it('production without a key: no payout either (503)', async () => {
      const off = createPaymentProvider({ NODE_ENV: 'production' });
      await expect(off.payOut({ payoutId: 'po-1', accountRef: 'acct_1', amountCents: 905 })).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(off.savePayoutAccount(SAVE)).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    const stripeConnect = (account: object = { id: 'acct_1', payouts_enabled: false }) => {
      const accounts = {
        create: jest.fn().mockResolvedValue(account),
        createExternalAccount: jest.fn().mockResolvedValue({ id: 'ba_2' }),
        retrieve: jest.fn().mockResolvedValue(account),
      };
      const accountLinks = { create: jest.fn().mockResolvedValue({ url: 'https://connect.stripe.com/setup/c/acct_1/x' }) };
      const transfers = { list: jest.fn().mockResolvedValue({ data: [] }), create: jest.fn().mockResolvedValue({ id: 'tr_1' }) };
      const subscriptions = { update: jest.fn().mockResolvedValue({}) };
      return { provider: stripeProvider({ accounts, accountLinks, transfers, subscriptions } as never, 'whsec_1'), accounts, accountLinks, transfers, subscriptions };
    };

    it('with a key: a new payout account carries the IBAN as its EUR bank account, created ONCE per account and IBAN (idempotency key); no link written here', async () => {
      const { provider, accounts, accountLinks } = stripeConnect();
      await expect(provider.savePayoutAccount(SAVE)).resolves.toEqual({ accountRef: 'acct_1', verified: false });
      expect(accounts.create).toHaveBeenCalledWith(
        {
          type: 'custom',
          country: 'FR',
          business_type: 'individual',
          capabilities: { transfers: { requested: true } },
          external_account: { object: 'bank_account', country: 'FR', currency: 'eur', account_number: IBAN },
          metadata: { accountId: 'acc-1' },
        },
        { idempotencyKey: expect.stringMatching(/^payout-account-acc-1-[0-9a-f]{16}$/) },
      );
      const key = accounts.create.mock.calls[0][1].idempotencyKey;
      expect(key).not.toContain('30006000'); // never the IBAN itself
      expect(accountLinks.create).not.toHaveBeenCalled();
      // The identity check page: only on the creator's explicit action.
      await expect(provider.payoutAccountLink('acct_1', SAVE.returnUrl)).resolves.toBe('https://connect.stripe.com/setup/c/acct_1/x');
      expect(accountLinks.create).toHaveBeenCalledWith({ account: 'acct_1', type: 'account_onboarding', refresh_url: SAVE.returnUrl, return_url: SAVE.returnUrl });
    });

    it('with a key: a bank account the provider refuses is a French 400; its message never reaches the logs', async () => {
      const { provider, accounts } = stripeConnect();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      accounts.create.mockRejectedValueOnce(new Stripe.errors.StripeInvalidRequestError({ message: 'The bank account Yuki Moreau FR76… is invalid', type: 'invalid_request_error', code: 'account_number_invalid', param: 'external_account' }));
      await expect(provider.savePayoutAccount(SAVE)).rejects.toMatchObject({ status: 400, message: "Notre prestataire de paiement refuse ce compte bancaire : vérifiez l'IBAN ou utilisez un autre compte." });
      expect(warn.mock.calls.flat().join(' ')).toContain('account_number_invalid');
      expect(warn.mock.calls.flat().join(' ')).not.toContain('Yuki');
      warn.mockRestore();
    });

    it('with a key: a new IBAN on an existing account becomes its default EUR bank account; verified, no link', async () => {
      const { provider, accounts, accountLinks } = stripeConnect({ id: 'acct_1', payouts_enabled: true });
      await expect(provider.savePayoutAccount({ ...SAVE, accountRef: 'acct_1', iban: 'DE89370400440532013000' })).resolves.toEqual({ accountRef: 'acct_1', verified: true });
      expect(accounts.create).not.toHaveBeenCalled();
      expect(accounts.createExternalAccount).toHaveBeenCalledWith('acct_1', {
        external_account: { object: 'bank_account', country: 'DE', currency: 'eur', account_number: 'DE89370400440532013000' },
        default_for_currency: true,
      });
      expect(accountLinks.create).not.toHaveBeenCalled();
    });

    it('with a key: a payout is ONE transfer, found again by its group on a retry (idempotent past the 24 h key window)', async () => {
      const { provider, transfers } = stripeConnect();
      await expect(provider.payOut({ payoutId: 'po-1', accountRef: 'acct_1', amountCents: 905 })).resolves.toEqual({ ref: 'tr_1' });
      expect(transfers.create).toHaveBeenCalledWith(
        { amount: 905, currency: 'eur', destination: 'acct_1', transfer_group: 'po-1', metadata: { payoutId: 'po-1' } },
        { idempotencyKey: 'payout-po-1' },
      );
      transfers.create.mockClear();
      transfers.list.mockResolvedValue({ data: [{ id: 'tr_1' }] });
      await expect(provider.payOut({ payoutId: 'po-1', accountRef: 'acct_1', amountCents: 905 })).resolves.toEqual({ ref: 'tr_1' });
      expect(transfers.list).toHaveBeenCalledWith({ transfer_group: 'po-1', limit: 1 });
      expect(transfers.create).not.toHaveBeenCalled();
    });

    it('with a key: an account the provider refuses to pay is a PayoutRejectedError (final); a network failure is not (retried)', async () => {
      const { provider, transfers } = stripeConnect();
      transfers.create.mockRejectedValueOnce(new Stripe.errors.StripeInvalidRequestError({ message: 'Your destination account needs to have at least one of the following capabilities enabled: transfers', type: 'invalid_request_error' }));
      await expect(provider.payOut({ payoutId: 'po-1', accountRef: 'acct_1', amountCents: 905 })).rejects.toBeInstanceOf(PayoutRejectedError);
      transfers.create.mockRejectedValueOnce(new Stripe.errors.StripeConnectionError({ message: 'timeout', type: 'api_error' }));
      await expect(provider.payOut({ payoutId: 'po-1', accountRef: 'acct_1', amountCents: 905 })).rejects.not.toBeInstanceOf(PayoutRejectedError);
      // Fix round 1: money not available yet, a rate limit or a lock are worth retrying, never a final « Échec ».
      for (const err of [
        new Stripe.errors.StripeInvalidRequestError({ message: 'Insufficient funds', type: 'invalid_request_error', code: 'balance_insufficient' }),
        new Stripe.errors.StripeInvalidRequestError({ message: 'Lock timeout', type: 'invalid_request_error', code: 'lock_timeout' }),
        new Stripe.errors.StripeRateLimitError({ message: 'Too many requests', type: 'rate_limit_error', code: 'rate_limit' }),
      ]) {
        transfers.create.mockRejectedValueOnce(err);
        await expect(provider.payOut({ payoutId: 'po-1', accountRef: 'acct_1', amountCents: 905 })).rejects.not.toBeInstanceOf(PayoutRejectedError);
      }
      await expect(provider.payOut({ payoutId: 'po-1', accountRef: null, amountCents: 905 })).rejects.toBeInstanceOf(PayoutRejectedError);
    });

    it('MR-4 × MR-6: retagging a subscription names the tier its next invoices pay for, the upgrade tag cleared', async () => {
      const { provider, subscriptions } = stripeConnect();
      await provider.retagTier('sub_stripe_1', 'sub-1', 'tier-4');
      expect(subscriptions.update).toHaveBeenCalledWith('sub_stripe_1', { metadata: { subscriptionId: 'sub-1', tierId: 'tier-4', upgradeTierId: '' } });
    });

    it('reconciliation: the money that reached the balance (balance transactions by created), matched to our ledger keys', async () => {
      const list = (rows: object[]) => jest.fn(() => ({ async *[Symbol.asyncIterator]() { yield* rows; } }));
      const stripe = {
        // Which payment intents are ours, looked up two days back (an invoice or a checkout precedes its money).
        invoicePayments: {
          list: jest.fn((params: { payment?: { payment_intent: string } }) => {
            // A lookup by payment (an older charge's refund or dispute): the invoice it paid.
            if (params.payment) {
              const ours = params.payment.payment_intent === 'pi_sub_old';
              return Promise.resolve({ data: ours ? [{ invoice: { id: 'in_0', parent: { subscription_details: { metadata: { subscriptionId: 'sub-1' } } } } }] : [] });
            }
            return {
              async *[Symbol.asyncIterator]() {
                yield* [
                  { invoice: { id: 'in_1', parent: { subscription_details: { metadata: { subscriptionId: 'sub-1' } } } }, payment: { payment_intent: 'pi_sub' } },
                  { invoice: { id: 'in_other', parent: null }, payment: { payment_intent: 'pi_other' } }, // not one of ours
                ];
              },
            };
          }),
        },
        checkout: { sessions: { list: list([
          { id: 'cs_1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_don', metadata: { donationId: 'don-1' } },
          { id: 'cs_3', mode: 'subscription', payment_status: 'paid', payment_intent: null, metadata: {} },
        ]) } },
        balanceTransactions: { list: list([
          { id: 'txn_1', type: 'charge', amount: 1200, created: 100, source: { id: 'ch_1', payment_intent: 'pi_sub' } },
          { id: 'txn_2', type: 'payment', amount: 500, created: 200, source: { id: 'py_1', payment_intent: 'pi_don' } },
          { id: 'txn_3', type: 'charge', amount: 900, created: 200, source: { id: 'ch_x', payment_intent: 'pi_other' } },
          { id: 'txn_4', type: 'transfer', amount: -905, created: 300, source: { id: 'tr_1', amount: 905, metadata: { payoutId: 'po-1' } } },
          { id: 'txn_5', type: 'transfer', amount: -50, created: 300, source: { id: 'tr_x', amount: 50, metadata: {} } },
          // MR-7: refunds and disputes, ours only (a refund of ours by its metadata, else by its payment).
          { id: 'txn_6', type: 'refund', amount: -500, created: 250, source: { id: 're_1', amount: 500, payment_intent: 'pi_don', metadata: {} } },
          { id: 'txn_7', type: 'refund', amount: -300, created: 250, source: { id: 're_mine', amount: 300, payment_intent: 'pi_old', metadata: { refundId: 'ref-1' } } },
          { id: 'txn_8', type: 'refund', amount: -100, created: 250, source: { id: 're_x', amount: 100, payment_intent: 'pi_stranger', metadata: {} } },
          { id: 'txn_9', type: 'adjustment', amount: -1200, created: 260, source: { id: 'dp_1', object: 'dispute', payment_intent: 'pi_sub_old' } },
        ]) },
        paymentIntents: { retrieve: jest.fn().mockResolvedValue({ metadata: {} }) },
      };
      const provider = stripeProvider(stripe as never, 'whsec_1');
      await expect(provider.moneyBetween(new Date(200_000_000), new Date(300_000_000))).resolves.toEqual({
        charges: [
          { ref: 'in_1', amountCents: 1200, at: new Date(100_000) },
          { ref: 'pi_don', amountCents: 500, at: new Date(200_000) },
        ],
        transfers: [
          { ref: 'tr_1', amountCents: 905, at: new Date(300_000), payoutId: 'po-1' },
          { ref: 'tr_x', amountCents: 50, at: new Date(300_000), payoutId: null },
        ],
        refunds: [
          { ref: 're_1', amountCents: 500, at: new Date(250_000) },
          { ref: 're_mine', amountCents: 300, at: new Date(250_000) },
        ],
        disputes: [{ ref: 'dp_1', amountCents: -1200, at: new Date(260_000) }],
      });
      expect(stripe.balanceTransactions.list).toHaveBeenCalledWith({ created: { gte: 200_000, lt: 300_000 }, limit: 100, expand: ['data.source'] });
      expect(stripe.invoicePayments.list).toHaveBeenCalledWith({ created: { gte: 200_000 - 2 * 86_400, lt: 300_000 }, status: 'paid', limit: 100, expand: ['data.invoice'] });
      expect(stripe.invoicePayments.list).toHaveBeenCalledWith({ payment: { type: 'payment_intent', payment_intent: 'pi_stranger' }, limit: 1, expand: ['data.invoice'] });
      expect(stripe.paymentIntents.retrieve).toHaveBeenCalledWith('pi_stranger'); // not an invoice's: a donation's?
    });

    it('reconciliation: a subscription\'s tier tag as the provider holds it (null with the fake)', async () => {
      const stripe = { subscriptions: { retrieve: jest.fn().mockResolvedValue({ metadata: { subscriptionId: 'sub-1', tierId: 'tier-4' } }) } };
      await expect(stripeProvider(stripe as never, 'whsec_1').subscriptionTierTag('sub_1')).resolves.toBe('tier-4');
      await expect(createPaymentProvider({}).subscriptionTierTag('sub_1')).resolves.toBeNull();
    });

    it('with a key: Connect events (payout accounts) verify against their own endpoint secret', () => {
      const sign = (payload: string, secret: string) => Stripe.webhooks.generateTestHeaderString({ payload, secret });
      const provider = stripeProvider(new Stripe('sk_test_1') as never, 'whsec_main', 'whsec_connect');
      const body = JSON.stringify({ id: 'evt_1', type: 'account.updated', created: 1, data: { object: {} } });
      expect(provider.verifyEvent(Buffer.from(body), sign(body, 'whsec_main')).id).toBe('evt_1');
      expect(provider.verifyEvent(Buffer.from(body), sign(body, 'whsec_connect')).id).toBe('evt_1');
      expect(() => provider.verifyEvent(Buffer.from(body), sign(body, 'whsec_other'))).toThrow();
    });
  });

  it('webOrigin takes the first configured web origin', () => {
    expect(webOrigin({ WEB_ORIGIN: 'https://encre.example, https://preview.example' })).toBe('https://encre.example');
    expect(webOrigin({})).toBe('http://localhost:3000');
  });

  describe('MR-7 refunds: once per refund id', () => {
    const refundsOf = (existing: object[] = []) => ({
      list: jest.fn().mockResolvedValue({ data: existing }),
      create: jest.fn().mockResolvedValue({ id: 're_new', status: 'succeeded' }),
    });

    it('a subscription invoice: its provider payment is looked up, then refunded with the refund id as idempotency key and metadata', async () => {
      const stripe = { invoicePayments: { list: jest.fn().mockResolvedValue({ data: [{ payment: { payment_intent: 'pi_inv' } }] }) }, refunds: refundsOf() };
      const out = await stripeProvider(stripe as never, 'whsec_1').refund({ refundId: 'ref-1', paymentRef: 'in_1', paymentIntentRef: null, amountCents: 500 });
      expect(stripe.invoicePayments.list).toHaveBeenCalledWith({ invoice: 'in_1', status: 'paid', limit: 1 });
      expect(stripe.refunds.create).toHaveBeenCalledWith({ payment_intent: 'pi_inv', amount: 500, metadata: { refundId: 'ref-1' } }, { idempotencyKey: 'refund-ref-1' });
      expect(out).toEqual({ ref: 're_new', status: 'succeeded', paymentIntentRef: 'pi_inv' });
    });

    it('a retry past the provider\'s 24 h key window finds the refund it already made (by its metadata): never twice', async () => {
      const stripe = { refunds: refundsOf([{ id: 're_other', status: 'succeeded', metadata: {} }, { id: 're_mine', status: 'pending', metadata: { refundId: 'ref-1' } }]) };
      const out = await stripeProvider(stripe as never, 'whsec_1').refund({ refundId: 'ref-1', paymentRef: 'pi_1', paymentIntentRef: 'pi_1', amountCents: 500 });
      expect(out).toEqual({ ref: 're_mine', status: 'pending', paymentIntentRef: 'pi_1' });
      expect(stripe.refunds.create).not.toHaveBeenCalled();
    });

    it('refused for good (already refunded, a disputed charge) is a RefundRejectedError; a rate limit is retried', async () => {
      const refused = refundsOf();
      refused.create.mockRejectedValue(new Stripe.errors.StripeInvalidRequestError({ message: 'already refunded', code: 'charge_already_refunded' } as never));
      await expect(stripeProvider({ refunds: refused } as never, 'whsec_1').refund({ refundId: 'ref-1', paymentRef: 'pi_1', paymentIntentRef: null, amountCents: 5 })).rejects.toMatchObject({
        constructor: RefundRejectedError,
        code: 'charge_already_refunded',
      });
      const limited = refundsOf();
      limited.create.mockRejectedValue(new Stripe.errors.StripeInvalidRequestError({ message: 'slow down', code: 'rate_limit' } as never));
      await expect(stripeProvider({ refunds: limited } as never, 'whsec_1').refund({ refundId: 'ref-1', paymentRef: 'pi_1', paymentIntentRef: null, amountCents: 5 })).rejects.not.toBeInstanceOf(RefundRejectedError);
    });

    it('the local fake refunds at once', async () => {
      await expect(createPaymentProvider({}).refund({ refundId: 'ref-9', paymentRef: 'pi_sim', paymentIntentRef: 'pi_sim', amountCents: 300 })).resolves.toEqual({ ref: 're_sim_ref-9', status: 'succeeded', paymentIntentRef: 'pi_sim' });
    });
  });

  describe('MR-7 fix round 1: the provider payment behind a subscription charge, both ways', () => {
    it('an invoice\'s payment intent (recorded with the charge), and the invoice a payment intent paid (an older charge\'s refund or dispute)', async () => {
      const stripe = {
        invoicePayments: {
          list: jest
            .fn()
            .mockResolvedValueOnce({ data: [{ payment: { payment_intent: 'pi_inv' } }] })
            .mockResolvedValueOnce({ data: [{ invoice: 'in_7' }] })
            .mockResolvedValueOnce({ data: [] }),
        },
      };
      const provider = stripeProvider(stripe as never, 'whsec_1');
      await expect(provider.invoicePaymentIntent('in_1')).resolves.toBe('pi_inv');
      expect(stripe.invoicePayments.list).toHaveBeenNthCalledWith(1, { invoice: 'in_1', status: 'paid', limit: 1 });
      await expect(provider.paymentIntentInvoice('pi_inv')).resolves.toBe('in_7');
      expect(stripe.invoicePayments.list).toHaveBeenNthCalledWith(2, { payment: { type: 'payment_intent', payment_intent: 'pi_inv' }, limit: 1 });
      await expect(provider.paymentIntentInvoice('pi_don')).resolves.toBeNull();
      await expect(createPaymentProvider({}).invoicePaymentIntent('in_sim')).resolves.toBeNull();
      await expect(createPaymentProvider({}).paymentIntentInvoice('pi_sim')).resolves.toBeNull();
    });
  });
});
