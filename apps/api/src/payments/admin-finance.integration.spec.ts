/**
 * AD-12 « Finances » against a REAL Postgres (:5436; :5433 is another project's, never written to). Skips when
 * unreachable. The money rules are the SQL's and the transactions': an adjustment feeds the MR-6 balance and is paid
 * once, a freeze stops every new payout but never accrual, every action is one transaction with its idempotency key
 * (a replay writes nothing), and the AD-10 log gets it from the trigger, the admin as the actor.
 *
 * C is a creator (profile page, split v1 = C 100 %); F pays C twice (donations, 10 days ago): P1 2000 cents, P2 3000.
 */
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { FINANCE_SELF_ACTION_MESSAGE, PAYOUTS_FROZEN_MESSAGE, RECEIPT_ISSUER, payoutBreakdown } from '@encre-et-plume/shared';
import { createPaymentProvider } from './payment-provider';
import { createPayout, lockPayee, projectScheduledPayouts, redriveMoney, runScheduledPayouts, unpaidShares } from './payouts';
import { PayoutsProcessor } from '../queue/processors/payouts.processor';
import { PayoutsService } from './payouts.service';
import { RefundsService } from './refunds.service';
import { AdminFinanceService } from './admin-finance.service';
import { applyPaymentEvent } from './ledger';
import { ActionLogService } from '../action-log/action-log.service';
import { ADJUSTMENTS_SPEC, DISPUTES_SPEC, FREEZES_SPEC, REFUND_REQUESTS_SPEC, TX_SPEC } from './admin-finance.service';
/** A parsed list query for a finance spec (what the controller's parseAdminListQuery hands the service). */
const L = (spec: { defaultSort: string; defaultDir: string }, filters: Record<string, string[]> = {}, over: object = {}) =>
  ({ sort: spec.defaultSort, dir: spec.defaultDir, page: 1, size: 25, filters, ...over }) as never;

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const ids: Record<string, string> = {};
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const key = () => randomUUID();

const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
const redis = { setNx: jest.fn().mockResolvedValue(true), delIfEquals: jest.fn().mockResolvedValue(undefined), get: jest.fn().mockResolvedValue(null) };
const notifications = { create: jest.fn().mockResolvedValue(undefined) };
const email = { send: jest.fn().mockResolvedValue(undefined) };
const fake = createPaymentProvider({ WEB_ORIGIN: 'http://localhost:3000' });
const actionLog = new ActionLogService(prisma as never);
const refunds = new RefundsService(prisma as never, queue as never, notifications as never, email as never, actionLog);
const payouts = new PayoutsService(prisma as never, queue as never, fake, redis as never);
const subscriptions = { cancel: jest.fn() };
const service = new AdminFinanceService(prisma as never, refunds, payouts, subscriptions as never, notifications as never, email as never, actionLog, redis as never, queue as never);
const sum = (rows: { cents: number }[]) => rows.reduce((s, r) => s + r.cents, 0);
/** A paid payment carries its receipt number (Payment_receipt_check). */
const receiptNumber = async () => (await prisma.$queryRaw<{ value: number }[]>`UPDATE "ReceiptCounter" SET value = value + 1 WHERE id = 1 RETURNING value`)[0].value;

async function payment(k: string, amount: number) {
  const don = await prisma.donation.create({ data: { donorId: ids.F, scope: 'profile', scopeId: ids.C, amountCents: amount, status: 'paid', paidAt: ago(10) } });
  const earning = await prisma.earning.create({
    data: { kind: 'donation', scope: 'profile', scopeId: ids.C, amountCents: amount, earnedAt: ago(10), providerRef: `pi_ad12_${k}_${tag}`, donationId: don.id, splitId: ids.v1 },
  });
  const [{ value }] = await prisma.$queryRaw<{ value: number }[]>`UPDATE "ReceiptCounter" SET value = value + 1 WHERE id = 1 RETURNING value`;
  const p = await prisma.payment.create({
    data: {
      payerId: ids.F, kind: 'donation', refId: don.id, scope: 'profile', scopeId: ids.C, amountCents: amount, status: 'paid', receiptNumber: value,
      providerRef: earning.providerRef, paymentIntentRef: earning.providerRef, earningId: earning.id, paidAt: ago(10), createdAt: ago(10),
      description: 'Don : Atelier AD12', issuer: RECEIPT_ISSUER, legalUrl: null,
    },
  });
  ids[`pay_${k}`] = p.id;
  ids[`earn_${k}`] = earning.id;
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1 FROM "FinanceAudit" LIMIT 1`;
    dbAvailable = true;
  } catch {
    console.warn('admin-finance.integration: database unreachable (or AD-12 not migrated), skipping');
    return;
  }
  const account = (name: string, role: 'admin' | 'utilisateur' = 'utilisateur') =>
    prisma.account.create({ data: { displayName: `AD12 ${name}`, email: `ad12-${name}-${tag}@example.test`, passwordHash: 'x', profileSlug: `ad12-${name}-${tag}`, role } });
  const [c, f, admin] = await Promise.all([account('c'), account('fan'), account('admin', 'admin')]);
  Object.assign(ids, { C: c.id, F: f.id, ADMIN: admin.id });
  ids.v1 = (await prisma.revenueSplit.create({ data: { scope: 'profile', scopeId: c.id, version: 1, shares: [{ accountId: c.id, pct: 100 }], createdAt: ago(30) } })).id;
  await prisma.payoutMethod.create({ data: { accountId: c.id, ibanLast4: '0189', providerRef: `acct_ad12_${tag}`, verified: true } });
  await payment('p1', 2000);
  await payment('p2', 3000);
});

afterAll(async () => {
  if (dbAvailable && ids.C) {
    const people = [ids.C, ids.F, ids.ADMIN];
    await prisma.payout.deleteMany({ where: { creatorId: { in: people } } }); // items cascade
    await prisma.userActionLog.deleteMany({ where: { actorId: { in: people } } });
    await prisma.financeAudit.deleteMany({ where: { actorId: ids.ADMIN } });
    await prisma.balanceAdjustment.deleteMany({ where: { creatorId: { in: people } } });
    await prisma.payoutFreeze.deleteMany({ where: { accountId: { in: people } } });
    await prisma.dispute.deleteMany({ where: { payment: { payerId: ids.F } } });
    await prisma.refund.deleteMany({ where: { payment: { payerId: ids.F } } });
    await prisma.refundRequest.deleteMany({ where: { requesterId: ids.F } });
    await prisma.payment.deleteMany({ where: { payerId: ids.F } });
    await prisma.earning.deleteMany({ where: { scopeId: ids.C, reversesId: { not: null } } });
    await prisma.earning.deleteMany({ where: { scopeId: ids.C } });
    await prisma.donation.deleteMany({ where: { donorId: ids.F } });
    await prisma.revenueSplit.deleteMany({ where: { scopeId: ids.C } });
    await prisma.payoutMethod.deleteMany({ where: { accountId: ids.C } });
    await prisma.notification.deleteMany({ where: { recipientId: { in: people } } });
    await prisma.account.deleteMany({ where: { id: { in: people } } });
  }
  await prisma.$disconnect();
});

describe('AD-12 balance adjustments (append-only, feeding the MR-6 balance)', () => {
  it('an adjustment is one transaction with its audit row and its AD-10 log entry (the admin as actor); a replay writes nothing', async () => {
    if (!dbAvailable) return;
    const k = key();
    const first = await service.adjust(ids.ADMIN, ids.C, { amountCents: 750, reason: 'Écart de rapprochement du 3 décembre', idempotencyKey: k });
    expect(first).toMatchObject({ action: 'balance_adjusted', amountCents: 750, replayed: false });
    const again = await service.adjust(ids.ADMIN, ids.C, { amountCents: 750, reason: 'Écart de rapprochement du 3 décembre', idempotencyKey: k });
    expect(again).toMatchObject({ id: first.id, replayed: true });
    expect(await prisma.balanceAdjustment.count({ where: { creatorId: ids.C } })).toBe(1);
    expect(await prisma.financeAudit.count({ where: { idempotencyKey: k } })).toBe(1);
    const log = await prisma.userActionLog.findMany({ where: { actorId: ids.ADMIN, action: 'balance_adjusted' } });
    expect(log).toEqual([expect.objectContaining({ targetType: 'account', targetId: ids.C, metadata: { amountCents: 750 } })]);
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: ids.C, type: 'payout' }));
  });

  it('it counts at once in the available balance (no 7-day wait), and a payout settles it exactly once', async () => {
    if (!dbAvailable) return;
    const shares = await unpaidShares(prisma as never, ids.C);
    expect(sum(shares)).toBe(2000 + 3000 + 750);
    const balance = await payouts.balance(ids.C);
    expect(balance.availableCents).toBe(5750);
    // Ruling (fix round 1): a correction is not revenue: the commission and its VAT are on the 5000 of revenue only.
    expect(balance.breakdown).toEqual(payoutBreakdown(5000, 750));
    const payout = await prisma.$transaction((tx) => createPayout(tx, ids.C, { destinationRef: null }));
    expect(payout).toMatchObject({ grossCents: 5000, commissionCents: 400, vatCents: 80, adjustmentCents: 750, netCents: 5000 - 400 - 80 + 750 });
    const items = await prisma.payoutItem.findMany({ where: { payoutId: payout!.id } });
    expect(items.filter((i) => i.adjustmentId)).toHaveLength(1);
    expect(sum(await unpaidShares(prisma as never, ids.C))).toBe(0); // paid once
    await prisma.payout.update({ where: { id: payout!.id }, data: { status: 'paid', paidAt: new Date() } });
  });

  it('a negative adjustment nets against the balance (it may go below zero); zero, a blank motif or a key reused for another action are refused', async () => {
    if (!dbAvailable) return;
    await service.adjust(ids.ADMIN, ids.C, { amountCents: -300, reason: 'Trop-perçu du versement de novembre', idempotencyKey: key() });
    expect(sum(await unpaidShares(prisma as never, ids.C))).toBe(-300);
    await expect(service.adjust(ids.ADMIN, ids.C, { amountCents: 0, reason: 'x', idempotencyKey: key() })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.adjust(ids.ADMIN, ids.C, { amountCents: 100, reason: '   ', idempotencyKey: key() })).rejects.toBeInstanceOf(BadRequestException);
    const used = (await prisma.financeAudit.findFirstOrThrow({ where: { action: 'balance_adjusted', actorId: ids.ADMIN } })).idempotencyKey;
    await expect(service.freeze(ids.ADMIN, ids.C, { reason: 'Soupçon de fraude', idempotencyKey: used })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.adjust(ids.ADMIN, randomUUID(), { amountCents: 100, reason: 'x', idempotencyKey: key() })).rejects.toBeInstanceOf(NotFoundException);
    // Back to zero for the next tests (corrections are new entries).
    await service.adjust(ids.ADMIN, ids.C, { amountCents: 300, reason: 'Annulation de la correction précédente', idempotencyKey: key() });
  });
});

describe('AD-12 payout freeze: blocks withdrawals and the monthly run, never accrual', () => {
  it('frozen: the balance says so, a withdrawal and the monthly run make nothing, the earnings keep counting; lifted: back to normal', async () => {
    if (!dbAvailable) return;
    await service.freeze(ids.ADMIN, ids.C, { reason: 'Soupçon de fraude sur les dons', idempotencyKey: key() });
    await expect(service.freeze(ids.ADMIN, ids.C, { reason: 'Encore', idempotencyKey: key() })).rejects.toBeInstanceOf(ConflictException);
    await service.adjust(ids.ADMIN, ids.C, { amountCents: 2500, reason: 'Régularisation', idempotencyKey: key() });

    const balance = await payouts.balance(ids.C);
    expect(balance).toMatchObject({ blocked: 'frozen', availableCents: 2500 }); // accrual goes on
    await expect(payouts.withdraw(ids.C, 2500)).rejects.toThrow(new ForbiddenException(PAYOUTS_FROZEN_MESSAGE));
    await expect(prisma.$transaction((tx) => createPayout(tx, ids.C, { destinationRef: null }))).rejects.toBeInstanceOf(ForbiddenException);
    expect(await runScheduledPayouts(prisma as never, queue as never, { accountId: ids.C })).toBe(0);
    expect(await prisma.payout.count({ where: { creatorId: ids.C, status: 'processing' } })).toBe(0);

    const summary = await service.summary(ids.ADMIN, ids.C);
    expect(summary.freeze).toMatchObject({ reason: 'Soupçon de fraude sur les dons', frozenBy: 'AD12 admin' });
    expect(summary.method).toEqual({ ibanMasked: expect.stringContaining('0189'), verified: true });
    expect(summary.timeline.map((t) => t.kind)).toContain('payout_frozen');
    expect(await prisma.userActionLog.count({ where: { actorId: ids.ADMIN, action: 'finance_view', targetId: ids.C } })).toBe(1); // the read is logged

    await service.unfreeze(ids.ADMIN, ids.C, { reason: 'Vérification terminée', idempotencyKey: key() });
    await expect(service.unfreeze(ids.ADMIN, ids.C, { reason: 'Encore', idempotencyKey: key() })).rejects.toBeInstanceOf(ConflictException);
    expect((await payouts.balance(ids.C)).blocked).toBeNull();
    expect(await runScheduledPayouts(prisma as never, queue as never, { accountId: ids.C })).toBe(1);
    // -3,00 €, +3,00 € and +25,00 € of adjustments and no revenue: paid exactly as they are, no commission.
    expect(await prisma.payout.findFirstOrThrow({ where: { creatorId: ids.C, status: 'processing' } })).toMatchObject({ grossCents: 0, commissionCents: 0, vatCents: 0, adjustmentCents: 2500, netCents: 2500 });
    const logged = await prisma.userActionLog.findMany({ where: { actorId: ids.ADMIN, action: { in: ['payout_frozen', 'payout_unfrozen'] } }, orderBy: { createdAt: 'asc' } });
    expect(logged.map((l) => l.action)).toEqual(['payout_frozen', 'payout_unfrozen']);
  });
});

describe('AD-12 refunds: the MR-7 machinery, capped server-side, idempotent', () => {
  it('an admin refund needs a motif, is capped at the un-refunded remainder, opens one pending refund queued after commit; a replay opens none', async () => {
    if (!dbAvailable) return;
    await expect(service.refund(ids.ADMIN, ids.pay_p1, { reason: '', idempotencyKey: key() })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.refund(ids.ADMIN, ids.pay_p1, { amountCents: 2001, reason: 'Geste commercial', idempotencyKey: key() })).rejects.toBeInstanceOf(BadRequestException);
    const k = key();
    queue.enqueue.mockClear();
    const res = await service.refund(ids.ADMIN, ids.pay_p1, { amountCents: 500, reason: 'Geste commercial', idempotencyKey: k });
    expect(res).toMatchObject({ action: 'refund_issued', amountCents: 500, replayed: false });
    expect((await service.refund(ids.ADMIN, ids.pay_p1, { amountCents: 500, reason: 'Geste commercial', idempotencyKey: k })).replayed).toBe(true);
    const opened = await prisma.refund.findMany({ where: { paymentId: ids.pay_p1 } });
    expect(opened).toEqual([expect.objectContaining({ amountCents: 500, status: 'pending', reason: 'admin', actorId: ids.ADMIN })]);
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
    const detail = await service.paymentDetail(ids.ADMIN, ids.pay_p1);
    expect(detail.refundableCents).toBe(1500); // the pending refund counts
    expect(detail.timeline).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'refund_issued', actor: 'AD12 admin', note: 'Geste commercial', amountCents: 500 })]));
  });

  it('a request is approved (partial amount) or denied (motif sent), each once; the queue lists what waits', async () => {
    if (!dbAvailable) return;
    const req = await prisma.refundRequest.create({ data: { paymentId: ids.pay_p2, requesterId: ids.F, reason: 'paid_by_mistake' } });
    const pending = await service.refundRequests(ids.ADMIN, L(REFUND_REQUESTS_SPEC, { status: ['pending'] }));
    expect(pending.items.find((r) => r.id === req.id)).toMatchObject({ requester: { id: ids.F }, payment: { id: ids.pay_p2, refundableCents: 3000 } });
    expect((await service.counts()).refundRequests).toBeGreaterThanOrEqual(1);
    const k = key();
    await service.approve(ids.ADMIN, req.id, { amountCents: 1000, note: 'Accord partiel', idempotencyKey: k });
    expect((await service.approve(ids.ADMIN, req.id, { amountCents: 1000, note: 'Accord partiel', idempotencyKey: k })).replayed).toBe(true);
    await expect(service.approve(ids.ADMIN, req.id, { idempotencyKey: key() })).rejects.toBeInstanceOf(ConflictException);
    expect(await prisma.refund.count({ where: { requestId: req.id } })).toBe(1);

    const other = await prisma.refundRequest.create({ data: { paymentId: ids.pay_p1, requesterId: ids.F, reason: 'other' } });
    await expect(service.deny(ids.ADMIN, other.id, { note: ' ', idempotencyKey: key() })).rejects.toBeInstanceOf(BadRequestException);
    await service.deny(ids.ADMIN, other.id, { note: 'Contenu consulté', idempotencyKey: key() });
    expect(await prisma.refundRequest.findUniqueOrThrow({ where: { id: other.id } })).toMatchObject({ status: 'denied', decidedById: ids.ADMIN, decisionNote: 'Contenu consulté' });
    const actions = (await prisma.userActionLog.findMany({ where: { actorId: ids.ADMIN, targetType: 'payment' } })).map((l) => l.action);
    expect(actions).toEqual(expect.arrayContaining(['refund_issued', 'refund_request_approved', 'refund_request_denied']));
  });
});

describe('AD-12 disputes: rows written by the charge.dispute.* events', () => {
  const event = (type: string, status: string, extra: Record<string, unknown> = {}) => ({
    id: `evt_ad12_${type}_${status}_${tag}`,
    type,
    created: Math.floor(Date.now() / 1000),
    data: { object: { id: `dp_ad12_${tag}`, object: 'dispute', amount: 3000, currency: 'eur', status, reason: 'fraudulent', payment_intent: `pi_ad12_p2_${tag}`, ...extra } },
  });

  it('created → « Preuves requises » with its due date, updated → « Reçu », lost → « Perdu » with the clawback held from the creator; never moved back', async () => {
    if (!dbAvailable) return;
    const due = Math.floor(Date.now() / 1000) + 7 * 86400;
    await prisma.$transaction((tx) => applyPaymentEvent(tx, event('charge.dispute.created', 'needs_response', { evidence_details: { due_by: due } })));
    let row = await prisma.dispute.findUniqueOrThrow({ where: { pspDisputeId: `dp_ad12_${tag}` } });
    expect(row).toMatchObject({ paymentId: ids.pay_p2, status: 'evidence_required', amountCents: 3000, reason: 'fraudulent', dueBy: new Date(due * 1000) });
    expect((await service.counts()).disputes).toBeGreaterThanOrEqual(1);

    await prisma.$transaction((tx) => applyPaymentEvent(tx, event('charge.dispute.updated', 'under_review')));
    expect((await prisma.dispute.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('received');

    // « Preuves envoyées » is the staff's own flag: the status stays what the provider said.
    await service.updateDispute(ids.ADMIN, row.id, { note: 'Preuves envoyées depuis le tableau de bord', evidenceSubmitted: true, idempotencyKey: key() });
    expect(await prisma.dispute.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'received', evidenceSubmittedAt: expect.any(Date) });
    await expect(service.updateDispute(ids.ADMIN, row.id, { note: '', idempotencyKey: key() })).rejects.toBeInstanceOf(BadRequestException);

    await prisma.$transaction((tx) => applyPaymentEvent(tx, event('charge.dispute.closed', 'lost')));
    await prisma.$transaction((tx) => applyPaymentEvent(tx, { ...event('charge.dispute.updated', 'under_review'), id: `evt_ad12_late_${tag}` }));
    row = await prisma.dispute.findUniqueOrThrow({ where: { id: row.id } });
    expect(row.status).toBe('lost');
    expect(row.resolvedAt).not.toBeNull();
    await expect(service.updateDispute(ids.ADMIN, row.id, { note: 'Trop tard', idempotencyKey: key() })).rejects.toBeInstanceOf(ConflictException);

    const list = await service.disputes(L(DISPUTES_SPEC, { status: ['received', 'evidence_required', 'won', 'lost'] }));
    const mine = list.items.find((d) => d.id === row.id)!;
    expect(mine).toMatchObject({ status: 'lost', heldCents: 3000, payment: { id: ids.pay_p2, payer: { id: ids.F } } }); // the approved refund was not settled yet
    expect(mine.timeline.map((t) => t.kind)).toEqual(expect.arrayContaining(['dispute_opened', 'dispute_updated', 'dispute_lost']));
  });
});

describe('AD-12 transactions: one read across payments, refunds and payouts', () => {
  it('filters by person, type and status, paginated, newest first, with the parties named', async () => {
    if (!dbAvailable) return;
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const all = await service.transactions(L(TX_SPEC, { userId: [ids.C] }));
    expect(all.items.map((t) => t.type)).toEqual(expect.arrayContaining(['donation', 'refund', 'payout']));
    expect(all.items.every((t, i) => i === 0 || all.items[i - 1].at >= t.at)).toBe(true);
    const donation = all.items.find((t) => t.id === ids.pay_p1)!;
    expect(donation).toMatchObject({ type: 'donation', amountCents: 2000, from: { kind: 'account', id: ids.F, name: 'AD12 fan' }, to: { kind: 'account', id: ids.C }, paymentId: ids.pay_p1 });
    const payout = all.items.find((t) => t.type === 'payout')!;
    expect(payout).toMatchObject({ from: null, to: { id: ids.C, payoutsFrozen: false }, paymentId: null });

    const onlyRefunds = await service.transactions(L(TX_SPEC, { userId: [ids.F], type: ['refund'] }));
    expect(onlyRefunds.items.length).toBeGreaterThanOrEqual(1);
    expect(onlyRefunds.items.every((t) => t.type === 'refund' && t.from === null && t.to?.id === ids.F)).toBe(true);
    const pending = await service.transactions(L(TX_SPEC, { userId: [ids.F], status: ['pending'] }));
    expect(pending.items.every((t) => t.status === 'pending')).toBe(true);
    expect(pending.total).toBe(pending.items.length);
    const none = await service.transactions(L(TX_SPEC, { userId: [ids.C], atFrom: [new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10)] }));
    expect(none).toMatchObject({ items: [], total: 0 });
  });
});

describe('AD-1 queue, disputes, freezes and adjustments lists', () => {
  it('refund requests default to « En attente »; an unknown status, reason or sort is a 400; every sort runs', async () => {
    if (!dbAvailable) return;
    const def = await service.refundRequests(ids.ADMIN, L(REFUND_REQUESTS_SPEC));
    expect(def.items.every((r) => r.status === 'pending')).toBe(true);
    await expect(service.refundRequests(ids.ADMIN, L(REFUND_REQUESTS_SPEC, { status: ['paid'] }))).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.refundRequests(ids.ADMIN, L(REFUND_REQUESTS_SPEC, { reason: ['x'] }))).rejects.toBeInstanceOf(BadRequestException);
    for (const sort of REFUND_REQUESTS_SPEC.sorts) await expect(service.refundRequests(ids.ADMIN, L(REFUND_REQUESTS_SPEC, { status: ['pending', 'approved', 'denied'] }, { sort, dir: 'desc' }))).resolves.toBeDefined();
    const exp = await service.refundRequestsExport(L(REFUND_REQUESTS_SPEC, { status: ['pending', 'approved', 'denied'] }));
    expect((await exp.fetchChunk(0, 1000))[0]).toHaveLength(9);
  });

  it('disputes default to the ones still to fight; « open » is the same; every sort runs; the export has one row each', async () => {
    if (!dbAvailable) return;
    const def = await service.disputes(L(DISPUTES_SPEC));
    expect(def.items.every((d) => d.status === 'received' || d.status === 'evidence_required')).toBe(true);
    expect((await service.disputes(L(DISPUTES_SPEC, { status: ['open'] }))).total).toBe(def.total);
    await expect(service.disputes(L(DISPUTES_SPEC, { status: ['maybe'] }))).rejects.toBeInstanceOf(BadRequestException);
    for (const sort of DISPUTES_SPEC.sorts) await expect(service.disputes(L(DISPUTES_SPEC, {}, { sort, dir: 'asc' }))).resolves.toBeDefined();
    const all = L(DISPUTES_SPEC, { status: ['received', 'evidence_required', 'won', 'lost'] });
    const exp = await service.disputesExport(all);
    expect(await exp.fetchChunk(0, 1000)).toHaveLength(exp.total);
  });

  it('adjustments sort by amount, filter by person, refuse a malformed person; freezes sort by person', async () => {
    if (!dbAvailable) return;
    await service.adjust(ids.ADMIN, ids.C, { amountCents: -300, reason: 'Trop-perçu AD1', idempotencyKey: key() });
    await service.adjust(ids.ADMIN, ids.C, { amountCents: 500, reason: 'Écart AD1', idempotencyKey: key() });
    const asc = await service.adjustments(L(ADJUSTMENTS_SPEC, { creatorId: [ids.C] }, { sort: 'amount', dir: 'asc' }));
    const amounts = asc.items.map((a) => a.amountCents);
    expect(amounts).toEqual([...amounts].sort((a, b) => a - b));
    expect(asc.items.every((a) => a.creator.id === ids.C)).toBe(true);
    expect((await service.adjustments(L(ADJUSTMENTS_SPEC, {}, { q: 'trop-perçu ad1' }))).items.map((a) => a.reason)).toEqual(['Trop-perçu AD1']);
    await expect(service.adjustments(L(ADJUSTMENTS_SPEC, { creatorId: ['nobody'] }))).rejects.toBeInstanceOf(BadRequestException);
    const exp = await service.adjustmentsExport(L(ADJUSTMENTS_SPEC, { creatorId: [ids.C] }));
    const rows = await exp.fetchChunk(0, 1000);
    expect(rows).toHaveLength(exp.total);
    expect(rows.find((r) => r[3] === 'Trop-perçu AD1')).toEqual([expect.any(Date), expect.any(String), -3, 'Trop-perçu AD1', 'AD12 admin']);
    await expect(service.freezes(L(FREEZES_SPEC, {}, { sort: 'creator', dir: 'asc' }))).resolves.toBeDefined();
    expect((await service.freezesExport(L(FREEZES_SPEC))).total).toBeGreaterThanOrEqual(0);
  });
});

describe('AD-12 fix round 1: no self-service (another admin must act)', () => {
  const made: Record<string, string> = {};
  const pay = async (k: string, payerId: string, scope: 'profile' | 'project', scopeId: string) => {
    made[k] = (
      await prisma.payment.create({
        data: { payerId, kind: 'donation', refId: randomUUID(), scope, scopeId, amountCents: 1500, status: 'paid', receiptNumber: await receiptNumber(), providerRef: `pi_ad12_self_${k}_${tag}`, paidAt: ago(2), description: 'Don : AD12', issuer: RECEIPT_ISSUER },
      })
    ).id;
  };
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.refundRequest.deleteMany({ where: { paymentId: { in: [made.mine, made.toMe, made.toMyWork].filter(Boolean) } } });
    await prisma.payment.deleteMany({ where: { id: { in: [made.mine, made.toMe, made.toMyWork].filter(Boolean) } } });
    await prisma.subscription.deleteMany({ where: { supporterId: ids.ADMIN } });
    await prisma.supportTier.deleteMany({ where: { scopeId: ids.C, name: 'AD12 palier' } });
    if (made.work) {
      await prisma.workCreator.deleteMany({ where: { workId: made.work } });
      await prisma.work.deleteMany({ where: { id: made.work } });
    }
  });

  it('adjust, freeze and unfreeze on one\'s own account; refund, approve, deny on a payment one made or received; cancel one\'s own subscription: all 403', async () => {
    if (!dbAvailable) return;
    const self = new ForbiddenException(FINANCE_SELF_ACTION_MESSAGE);
    await expect(service.adjust(ids.ADMIN, ids.ADMIN, { amountCents: 100, reason: 'Moi', idempotencyKey: key() })).rejects.toThrow(self);
    await expect(service.freeze(ids.ADMIN, ids.ADMIN, { reason: 'Moi', idempotencyKey: key() })).rejects.toThrow(self);
    await expect(service.unfreeze(ids.ADMIN, ids.ADMIN, { reason: 'Moi', idempotencyKey: key() })).rejects.toThrow(self);

    const work = await prisma.work.create({ data: { slug: `ad12-w-${tag}`, title: 'Atelier AD12', genre: 'Seinen', publishedAt: new Date() } });
    made.work = work.id;
    await prisma.workCreator.create({ data: { workId: work.id, accountId: ids.ADMIN, role: 'scenariste', groupRole: 'leader', sharePct: 100 } });
    await pay('mine', ids.ADMIN, 'profile', ids.C); // the admin paid it
    await pay('toMe', ids.F, 'profile', ids.ADMIN); // the admin's own page received it
    await pay('toMyWork', ids.F, 'project', work.id); // a work the admin holds a credit on received it
    for (const p of [made.mine, made.toMe, made.toMyWork]) {
      await expect(service.refund(ids.ADMIN, p, { reason: 'Moi', idempotencyKey: key() })).rejects.toThrow(self);
    }
    const req = await prisma.refundRequest.create({ data: { paymentId: made.toMe, requesterId: ids.F, reason: 'other' } });
    // Round 2: the console is told, so it offers no action on it (a work credit counts: the server knows it, the page cannot).
    expect((await service.paymentDetail(ids.ADMIN, made.toMyWork)).ownMoney).toBe(true);
    expect((await service.paymentDetail(ids.ADMIN, ids.pay_p1)).ownMoney).toBe(false);
    const queue = await service.refundRequests(ids.ADMIN, L(REFUND_REQUESTS_SPEC, { status: ['pending'] }));
    expect(queue.items.find((r) => r.id === req.id)?.ownMoney).toBe(true);
    await expect(service.approve(ids.ADMIN, req.id, { idempotencyKey: key() })).rejects.toThrow(self);
    await expect(service.deny(ids.ADMIN, req.id, { note: 'Non', idempotencyKey: key() })).rejects.toThrow(self);

    const tier = await prisma.supportTier.create({ data: { scope: 'profile', scopeId: ids.C, name: 'AD12 palier', priceCents: 500 } });
    const sub = await prisma.subscription.create({ data: { supporterId: ids.ADMIN, scope: 'profile', scopeId: ids.C, tierId: tier.id, status: 'active', startedAt: ago(3), currentPeriodEnd: new Date(Date.now() + 20 * DAY) } });
    await expect(service.cancelSubscription(ids.ADMIN, sub.id, { reason: 'Moi', idempotencyKey: key() })).rejects.toThrow(self);
    expect(subscriptions.cancel).not.toHaveBeenCalled();
    // Nothing was written: no refund, no decision, no audit row.
    expect(await prisma.refund.count({ where: { paymentId: { in: [made.mine, made.toMe, made.toMyWork] } } })).toBe(0);
    expect(await prisma.refundRequest.findUniqueOrThrow({ where: { id: req.id } })).toMatchObject({ status: 'pending' });
    expect(await prisma.financeAudit.count({ where: { reason: 'Moi' } })).toBe(0);
  });
});

describe('AD-12 fix round 1: the freeze and a payout serialize on the payee lock; a frozen payout is parked, never transferred', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const settleInFlight = () => prisma.payout.updateMany({ where: { creatorId: ids.C, status: { in: ['processing', 'held'] } }, data: { status: 'paid', paidAt: new Date() } });

  it('a payout made first is parked by the freeze that waited for it, named in the answer; the job never transfers it; lifting queues it again', async () => {
    if (!dbAvailable) return;
    await settleInFlight();
    await service.adjust(ids.ADMIN, ids.C, { amountCents: 5000, reason: 'Régularisation', idempotencyKey: key() });
    const making = prisma.$transaction(async (tx) => {
      const p = await createPayout(tx, ids.C, { destinationRef: 'acct_x' });
      await sleep(400); // still uncommitted while the freeze starts
      return p;
    });
    await sleep(100);
    const frozen = await service.freeze(ids.ADMIN, ids.C, { reason: 'Contrôle', idempotencyKey: key() });
    const made = (await making)!;
    expect(frozen.heldPayouts).toEqual([{ id: made.id, netCents: made.netCents }]);
    expect(await prisma.payout.findUniqueOrThrow({ where: { id: made.id } })).toMatchObject({ status: 'held' });

    const transfer = jest.spyOn(fake, 'payOut');
    const worker = new PayoutsProcessor(prisma as never, queue as never, fake, redis as never);
    await worker.process({ payoutId: made.id }, { name: 'payout' } as never);
    expect(transfer).not.toHaveBeenCalled();
    expect(await prisma.payout.findUniqueOrThrow({ where: { id: made.id } })).toMatchObject({ status: 'held' });

    queue.enqueue.mockClear();
    await service.unfreeze(ids.ADMIN, ids.C, { reason: 'Contrôle terminé', idempotencyKey: key() });
    expect(await prisma.payout.findUniqueOrThrow({ where: { id: made.id } })).toMatchObject({ status: 'processing', redriveCount: 1 });
    expect(queue.enqueue).toHaveBeenCalledWith('payouts', 'payout', { payoutId: made.id }, expect.objectContaining({ idempotencyKey: `payout-${made.id}-redrive-1` }));
    transfer.mockRestore();
  });

  it('round 2: the park is one guarded update: no freeze any more (an unfreeze won) → the job transfers; a held payout left without a freeze is re-queued by the re-drive', async () => {
    if (!dbAvailable) return;
    await settleInFlight();
    await service.adjust(ids.ADMIN, ids.C, { amountCents: 3000, reason: 'Régularisation', idempotencyKey: key() });
    const free = (await prisma.$transaction((tx) => createPayout(tx, ids.C, { destinationRef: 'acct_x' })))!;
    const transfer = jest.spyOn(fake, 'payOut');
    const worker = new PayoutsProcessor(prisma as never, queue as never, fake, redis as never);
    await worker.process({ payoutId: free.id }, { name: 'payout' } as never);
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(await prisma.payout.findUniqueOrThrow({ where: { id: free.id } })).toMatchObject({ status: 'paid' });
    transfer.mockRestore();

    // A park that landed after the unfreeze (it saw the freeze an instant before): the sweep's backstop.
    await service.adjust(ids.ADMIN, ids.C, { amountCents: 3000, reason: 'Régularisation', idempotencyKey: key() });
    const stuck = (await prisma.$transaction((tx) => createPayout(tx, ids.C, { destinationRef: 'acct_x' })))!;
    await prisma.payout.update({ where: { id: stuck.id }, data: { status: 'held' } });
    await prisma.payoutFreeze.create({ data: { accountId: ids.C, reason: 'Encore gelé', frozenById: ids.ADMIN } });
    queue.enqueue.mockClear();
    expect((await redriveMoney(prisma as never, queue as never, { payoutIds: [stuck.id], eventIds: [], refundIds: [] })).payouts).toBe(0); // still frozen: stays held
    expect(await prisma.payout.findUniqueOrThrow({ where: { id: stuck.id } })).toMatchObject({ status: 'held' });
    await prisma.payoutFreeze.delete({ where: { accountId: ids.C } });
    expect((await redriveMoney(prisma as never, queue as never, { payoutIds: [stuck.id], eventIds: [], refundIds: [] })).payouts).toBe(1);
    expect(await prisma.payout.findUniqueOrThrow({ where: { id: stuck.id } })).toMatchObject({ status: 'processing', redriveCount: 1 });
    expect(queue.enqueue).toHaveBeenCalledWith('payouts', 'payout', { payoutId: stuck.id }, expect.objectContaining({ idempotencyKey: `payout-${stuck.id}-redrive-1` }));
    await settleInFlight();
  });

  it('a withdrawal racing a freeze that committed first is refused (it waited on the lock, then saw the freeze)', async () => {
    if (!dbAvailable) return;
    await settleInFlight();
    await service.adjust(ids.ADMIN, ids.C, { amountCents: 4000, reason: 'Régularisation', idempotencyKey: key() });
    const amount = (await payouts.balance(ids.C)).availableCents;
    const freezing = prisma.$transaction(async (tx) => {
      await lockPayee(tx, ids.C);
      await tx.payoutFreeze.create({ data: { accountId: ids.C, reason: 'Course', frozenById: ids.ADMIN } });
      await sleep(400);
    });
    await sleep(100);
    await expect(payouts.withdraw(ids.C, amount)).rejects.toThrow(new ForbiddenException(PAYOUTS_FROZEN_MESSAGE));
    await freezing;
    expect(await prisma.payout.count({ where: { creatorId: ids.C, status: { in: ['processing', 'held'] } } })).toBe(0);
    await prisma.payoutFreeze.delete({ where: { accountId: ids.C } });
  });

  it('a negative adjustment nets exactly (no commission refunded on it either); the projection of the next run says what it would pay', async () => {
    if (!dbAvailable) return;
    await settleInFlight();
    // 4000 of adjustment still unpaid from above, then -1250: 2750, paid as it is.
    await service.adjust(ids.ADMIN, ids.C, { amountCents: -1250, reason: 'Trop-perçu', idempotencyKey: key() });
    const projected = await projectScheduledPayouts(prisma as never, new Date(), { accountId: ids.C });
    expect(projected).toMatchObject({ payouts: 1, grossCents: 0, adjustmentCents: 2750, netCents: 2750, frozen: 0, inFlight: 0, belowMinimum: 0 });
    const payout = await prisma.$transaction((tx) => createPayout(tx, ids.C, { destinationRef: null }));
    expect(payout).toMatchObject({ adjustmentCents: 2750, netCents: 2750 });
    await settleInFlight();
  });
});

describe('AD-12 fix round 1: disputes, the window and the access log', () => {
  const at = (s: number) => Math.floor(Date.now() / 1000) + s;
  const ev = (id: string, type: string, status: string, created: number) => ({
    id: `evt_ad12_order_${id}_${tag}`,
    type,
    created,
    data: { object: { id: `dp_ad12_order_${tag}`, object: 'dispute', amount: 500, currency: 'eur', status, reason: 'duplicate', payment_intent: `pi_ad12_p1_${tag}` } },
  });

  it('a non-final event older than the last one applied never moves the status back', async () => {
    if (!dbAvailable) return;
    await prisma.$transaction((tx) => applyPaymentEvent(tx, ev('1', 'charge.dispute.created', 'needs_response', at(-60))));
    await prisma.$transaction((tx) => applyPaymentEvent(tx, ev('2', 'charge.dispute.updated', 'under_review', at(-10))));
    await prisma.$transaction((tx) => applyPaymentEvent(tx, ev('3', 'charge.dispute.updated', 'needs_response', at(-30)))); // late, older
    expect((await prisma.dispute.findUniqueOrThrow({ where: { pspDisputeId: `dp_ad12_order_${tag}` } })).status).toBe('received');
  });

  it('without a start date the list reads the last 90 days; an explicit start reaches further', async () => {
    if (!dbAvailable) return;
    const old = await prisma.payment.create({
      data: { payerId: ids.F, kind: 'donation', refId: randomUUID(), scope: 'profile', scopeId: ids.C, amountCents: 700, status: 'paid', receiptNumber: await receiptNumber(), providerRef: `pi_ad12_old_${tag}`, paidAt: ago(100), createdAt: ago(100), description: 'Don : ancien', issuer: RECEIPT_ISSUER },
    });
    expect((await service.transactions(L(TX_SPEC, { userId: [ids.F] }))).items.map((t) => t.id)).not.toContain(old.id);
    expect((await service.transactions(L(TX_SPEC, { userId: [ids.F], atFrom: [ago(120).toISOString().slice(0, 10)] }))).items.map((t) => t.id)).toContain(old.id);
  });

  it('opening a section is logged once per 15 minutes; a receipt download is logged before the PDF is served', async () => {
    if (!dbAvailable) return;
    await service.visited(ids.ADMIN, 'disputes');
    await service.visited(ids.ADMIN, 'disputes');
    await service.visited(ids.ADMIN, 'adjustments');
    const views = await prisma.userActionLog.findMany({ where: { actorId: ids.ADMIN, action: 'finance_view', targetType: null } });
    expect(views.map((v) => (v.metadata as { section: string }).section).sort()).toEqual(['adjustments', 'disputes']);
    const { pdf } = await service.receipt(ids.ADMIN, ids.pay_p1);
    expect(pdf.length).toBeGreaterThan(0);
    expect(await prisma.userActionLog.count({ where: { actorId: ids.ADMIN, action: 'finance_view', targetId: ids.pay_p1, metadata: { path: ['document'], equals: 'receipt' } } })).toBe(1);
  });
});
