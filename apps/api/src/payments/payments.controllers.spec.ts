import { GUARDS_METADATA } from '@nestjs/common/constants';
import { SessionGuard } from '../auth/guards/session.guard';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { TiersController } from './tiers.controller';
import { GoalsController } from './goals.controller';
import { SubscriptionsController } from './subscriptions.controller';
import { WebhooksController } from './webhooks.controller';
import { DonationsController } from './donations.controller';
import { SubscribersController } from './subscribers.controller';
import { RevenueController } from './revenue.controller';
import { PayoutsController } from './payouts.controller';
import { MyPaymentsController } from './my-payments.controller';

const guardsOf = (proto: object, method: string) =>
  (Reflect.getMetadata(GUARDS_METADATA, (proto as Record<string, unknown>)[method] as object) ?? []) as unknown[];

describe('payments controllers', () => {
  it('authorization: tiers are public to read, owner CRUD and subscribing need a session', () => {
    expect(guardsOf(TiersController.prototype, 'list')).toContain(OptionalSessionGuard);
    for (const m of ['create', 'update', 'remove']) expect(guardsOf(TiersController.prototype, m)).toContain(SessionGuard);
    expect(guardsOf(SubscriptionsController.prototype, 'create')).toContain(SessionGuard);
    expect(guardsOf(WebhooksController.prototype, 'paySimulated')).toContain(SessionGuard);
    // The provider authenticates the webhook by its signature, never by a session.
    expect(guardsOf(WebhooksController.prototype, 'stripe')).toEqual([]);
  });

  it('authorization: goals are public to read, owner writes need a session; the viewer reaches the service', async () => {
    expect(guardsOf(GoalsController.prototype, 'list')).toContain(OptionalSessionGuard);
    for (const m of ['create', 'update', 'remove']) expect(guardsOf(GoalsController.prototype, m)).toContain(SessionGuard);
    const goals = { list: jest.fn().mockResolvedValue({}) };
    await new GoalsController(goals as never).list({ scope: 'profile', id: 'acc-1' }, { accountId: 'v', identityDegraded: false } as never);
    expect(goals.list).toHaveBeenCalledWith('v', 'profile', 'acc-1', false);
  });

  it('GET /support/tiers hands the optional viewer to the service', async () => {
    const tiers = { list: jest.fn().mockResolvedValue({}) };
    const ctrl = new TiersController(tiers as never);
    await ctrl.list({ scope: 'project', id: 'work-1' }, { accountId: undefined, identityDegraded: true } as never);
    expect(tiers.list).toHaveBeenCalledWith(undefined, 'project', 'work-1', true);
  });

  it('the simulated confirm accepts only a simulated session id; a donation session pays the donation, else the subscription path', async () => {
    const SESSION = 'cs_sim_0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
    const subs = { paySimulated: jest.fn().mockResolvedValue(undefined) };
    const donations = { paySimulated: jest.fn().mockResolvedValue(false) };
    const ctrl = new WebhooksController({} as never, subs as never, donations as never);
    await expect(ctrl.paySimulated('../../etc', { accountId: 'a' } as never)).rejects.toThrow('Paiement introuvable ou expiré.');
    await ctrl.paySimulated(SESSION, { accountId: 'a' } as never);
    expect(donations.paySimulated).toHaveBeenCalledWith('a', SESSION);
    expect(subs.paySimulated).toHaveBeenCalledWith('a', SESSION);

    subs.paySimulated.mockClear();
    donations.paySimulated.mockResolvedValue(true);
    await ctrl.paySimulated(SESSION, { accountId: 'a' } as never);
    expect(subs.paySimulated).not.toHaveBeenCalled();
  });

  it('MR-3 authorization: donating, listing donations and thanking all need a session; the viewer reaches the service', async () => {
    for (const m of ['create', 'list', 'thank']) expect(guardsOf(DonationsController.prototype, m)).toContain(SessionGuard);
    const donations = { create: jest.fn(), list: jest.fn(), thank: jest.fn() };
    const ctrl = new DonationsController(donations as never);
    const req = { accountId: 'v', identityDegraded: true } as never;
    const body = { scope: 'project' as const, scopeId: 'work-1', amountCents: 500 };
    await ctrl.create(body, req);
    expect(donations.create).toHaveBeenCalledWith('v', body, true);
    await ctrl.list({ scope: 'profile', id: 'acc-1' }, req);
    expect(donations.list).toHaveBeenCalledWith('v', { scope: 'profile', id: 'acc-1' });
    await ctrl.thank('don-1', { message: 'Merci !' }, req);
    expect(donations.thank).toHaveBeenCalledWith('v', 'don-1', 'Merci !');
  });

  it('MR-4 authorization: managing a subscription and the roster need a session; the caller reaches the service', async () => {
    for (const m of ['create', 'mine', 'previewTierChange', 'changeTier', 'cancel', 'resume']) expect(guardsOf(SubscriptionsController.prototype, m)).toContain(SessionGuard);
    for (const m of ['roster', 'metrics']) expect(guardsOf(SubscribersController.prototype, m)).toContain(SessionGuard);
    const req = { accountId: 'v', identityDegraded: true } as never;

    const item = { scope: 'project', scopeId: 'work-1' };
    const subs = { listMine: jest.fn(), previewTierChange: jest.fn(), changeTier: jest.fn().mockResolvedValue({ subscription: item }), cancel: jest.fn().mockResolvedValue(item), resume: jest.fn().mockResolvedValue(item) };
    const ctrl = new SubscriptionsController(subs as never); // AD-10 log: in the service (subscriptions.service.spec.ts)
    await ctrl.mine({ cursor: 'sub-9' }, req);
    expect(subs.listMine).toHaveBeenCalledWith('v', 'sub-9');
    await ctrl.previewTierChange('sub-1', { tierId: 'tier-3' }, req);
    expect(subs.previewTierChange).toHaveBeenCalledWith('v', 'sub-1', 'tier-3', true);
    const change = { tierId: 'tier-3', prorationDate: 1_767_000_000, expectedAmountCents: 450, expectedPriceCents: 1200 };
    await ctrl.changeTier('sub-1', change, req);
    expect(subs.changeTier).toHaveBeenCalledWith('v', 'sub-1', change, true);
    await ctrl.cancel('sub-1', req);
    expect(subs.cancel).toHaveBeenCalledWith('v', 'sub-1');
    await ctrl.resume('sub-1', req);
    expect(subs.resume).toHaveBeenCalledWith('v', 'sub-1', true);

    const roster = { roster: jest.fn(), metrics: jest.fn() };
    const sctrl = new SubscribersController(roster as never);
    await sctrl.roster({ scope: 'project', id: 'work-1', filter: 'at_risk', sort: 'contribution', cursor: '30' }, req);
    expect(roster.roster).toHaveBeenCalledWith('v', { scope: 'project', id: 'work-1', filter: 'at_risk', cursor: '30' });
    await sctrl.metrics({ scope: 'project', id: 'work-1' }, req);
    expect(roster.metrics).toHaveBeenCalledWith('v', 'project', 'work-1');
  });

  it('MR-5 authorization: every « Revenus » read needs a session and reads the CALLER\'s own figures only', async () => {
    const methods = ['overview', 'projects', 'trend', 'byTier', 'activity'] as const;
    for (const m of methods) expect(guardsOf(RevenueController.prototype, m)).toContain(SessionGuard);
    const revenue = Object.fromEntries(methods.map((m) => [m, jest.fn().mockResolvedValue({})]));
    const ctrl = new RevenueController(revenue as never);
    const req = { accountId: 'acc-me' } as never;
    await ctrl.overview(req);
    expect(revenue.overview).toHaveBeenCalledWith('acc-me');
    await ctrl.projects({ cursor: '20' }, req);
    expect(revenue.projects).toHaveBeenCalledWith('acc-me', { cursor: '20' });
    await ctrl.trend({}, req);
    expect(revenue.trend).toHaveBeenCalledWith('acc-me', 8); // the 8 months drawn by default
    await ctrl.trend({ months: '12' as never }, req);
    expect(revenue.trend).toHaveBeenLastCalledWith('acc-me', 12);
    await ctrl.byTier(req);
    expect(revenue.byTier).toHaveBeenCalledWith('acc-me');
    await ctrl.activity({}, req);
    expect(revenue.activity).toHaveBeenCalledWith('acc-me', { cursor: undefined });
  });

  it('MR-6 authorization: « Versements » needs a session and acts on the CALLER\'s own balance, payouts and method only', async () => {
    const methods = ['balance', 'history', 'withdraw', 'method', 'saveMethod', 'startVerification'] as const;
    for (const m of methods) expect(guardsOf(PayoutsController.prototype, m)).toContain(SessionGuard);
    const payouts = Object.fromEntries(methods.map((m) => [m, jest.fn().mockResolvedValue({})]));
    const ctrl = new PayoutsController(payouts as never);
    const req = { accountId: 'acc-me' } as never;
    await ctrl.balance(req);
    expect(payouts.balance).toHaveBeenCalledWith('acc-me');
    await ctrl.history({ cursor: 'c' }, req);
    expect(payouts.history).toHaveBeenCalledWith('acc-me', { cursor: 'c' });
    await ctrl.withdraw({ amountCents: 1500 }, req);
    expect(payouts.withdraw).toHaveBeenCalledWith('acc-me', 1500);
    await ctrl.method(req);
    expect(payouts.method).toHaveBeenCalledWith('acc-me');
    await ctrl.saveMethod({ iban: 'FR7630006000011234567890189' }, req);
    expect(payouts.saveMethod).toHaveBeenCalledWith('acc-me', 'FR7630006000011234567890189');
    await ctrl.startVerification(req);
    expect(payouts.startVerification).toHaveBeenCalledWith('acc-me');
  });

  it('POST /webhooks/stripe passes the RAW body and the stripe-signature header, answers fast', async () => {
    const events = { ingest: jest.fn().mockResolvedValue(undefined) };
    const ctrl = new WebhooksController(events as never, {} as never, {} as never);
    const rawBody = Buffer.from('{"id":"evt_1"}');
    const res = await ctrl.stripe({ rawBody, headers: { 'stripe-signature': 't=1,v1=abc' } } as never);
    expect(events.ingest).toHaveBeenCalledWith(rawBody, 't=1,v1=abc');
    expect(res).toEqual({ received: true });
  });

  it('MR-7: every « Mes paiements » route needs a session; the session (never the client) says whose payments', async () => {
    for (const m of ['list', 'receipt', 'creditNote', 'requestRefund']) expect(guardsOf(MyPaymentsController.prototype, m)).toContain(SessionGuard);
    const refunds = {
      list: jest.fn().mockResolvedValue({ items: [], nextCursor: null }),
      receipt: jest.fn().mockResolvedValue({ fileName: 'recu-EP-000042.pdf', pdf: Buffer.from('%PDF-1.4') }),
      requestRefund: jest.fn().mockResolvedValue({}),
      creditNote: jest.fn().mockResolvedValue({ fileName: 'avoir-AV-000003.pdf', pdf: Buffer.from('%PDF-1.4') }),
    };
    const ctrl = new MyPaymentsController(refunds as never);
    const req = { accountId: 'me', ip: '10.0.0.1', headers: { 'user-agent': 'jest' } } as never;
    await ctrl.list({ cursor: undefined }, req);
    expect(refunds.list).toHaveBeenCalledWith('me', { cursor: undefined });
    const file = await ctrl.receipt('pay-1', req);
    expect(refunds.receipt).toHaveBeenCalledWith('me', 'pay-1');
    expect(file.getHeaders()).toMatchObject({ type: 'application/pdf', disposition: 'attachment; filename="recu-EP-000042.pdf"' });
    const note = await ctrl.creditNote('pay-1', 'ref-1', req);
    expect(refunds.creditNote).toHaveBeenCalledWith('me', 'pay-1', 'ref-1');
    expect(note.getHeaders()).toMatchObject({ type: 'application/pdf', disposition: 'attachment; filename="avoir-AV-000003.pdf"' });
    await ctrl.requestRefund('pay-1', { reason: 'other', details: 'x' }, req);
    expect(refunds.requestRefund).toHaveBeenCalledWith('me', 'pay-1', { reason: 'other', details: 'x' }, { ip: '10.0.0.1', userAgent: 'jest' });
  });
});
