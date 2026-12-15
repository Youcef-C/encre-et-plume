/**
 * MR-7 refunds against a REAL Postgres (:5436; :5433 is another project's, never written to). Skips when unreachable.
 *
 * The group: A and B co-author « W » under version 1 (A 60 / B 40). Two donations earned 10 days ago: P1 (1001 cents)
 * and P2 (2000 cents). The live split then moves to A 100 (version 2): a refund reverses an earning against ITS
 * version, never the live one. A's share of P2 is paid out before P2 is partly refunded.
 */
import { randomUUID } from 'node:crypto';
import { ConflictException, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { createPaymentProvider } from './payment-provider';
import { createPayout, redriveMoney, unpaidShares } from './payouts';
import { executeRefund, openRefund, settleRefund } from './refunds';
import { applyPaymentEvent } from './ledger';
import { RefundsService } from './refunds.service';
import { RECEIPT_ISSUER } from '@encre-et-plume/shared';
import { pdfText } from './pdf-text.testing';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const ids: Record<string, string> = {};
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const redis = { setNx: jest.fn().mockResolvedValue(true), delIfEquals: jest.fn().mockResolvedValue(undefined) };
const fake = createPaymentProvider({ WEB_ORIGIN: 'http://localhost:3000' });

const sum = (rows: { cents: number }[]) => rows.reduce((s, r) => s + r.cents, 0);
/** Fixtures of a test that may fail midway: removed by the top-level afterAll, first, whatever happened. */
const cleanups: (() => Promise<unknown>)[] = [];
const removeDonorFixture = (donorId: string, donationId: string) => async () => {
  const payments = (await prisma.payment.findMany({ where: { refId: donationId }, select: { id: true } })).map((x) => x.id);
  await prisma.refund.deleteMany({ where: { paymentId: { in: payments } } });
  await prisma.payment.deleteMany({ where: { id: { in: payments } } });
  await prisma.earning.deleteMany({ where: { donationId } });
  await prisma.donation.deleteMany({ where: { id: donationId } });
  await prisma.notification.deleteMany({ where: { recipientId: donorId } });
  await prisma.account.deleteMany({ where: { id: donorId } });
};
const sharesOf = async (who: string, earningKey: string) =>
  (await unpaidShares(prisma as never, ids[who])).filter((r) => r.earningId === ids[earningKey] || r.earningId === ids[`${earningKey}_rev`]);

async function payment(key: string, amount: number) {
  const earning = await prisma.earning.create({
    data: { kind: 'donation', scope: 'project', scopeId: ids.W, amountCents: amount, earnedAt: ago(10), providerRef: `pi_mr7_${key}_${tag}`, donationId: ids[`don_${key}`], splitId: ids.v1 },
  });
  ids[key] = earning.id;
  const [{ value }] = await prisma.$queryRaw<{ value: number }[]>`UPDATE "ReceiptCounter" SET value = value + 1 WHERE id = 1 RETURNING value`;
  const p = await prisma.payment.create({
    data: {
      payerId: ids.F, kind: 'donation', refId: ids[`don_${key}`], scope: 'project', scopeId: ids.W, amountCents: amount, status: 'paid',
      receiptNumber: value, providerRef: earning.providerRef, paymentIntentRef: earning.providerRef, earningId: earning.id, paidAt: ago(10), createdAt: ago(10),
      description: 'Don : Lames de Brume MR7', issuer: RECEIPT_ISSUER, legalUrl: 'http://localhost:3000/mentions-legales',
    },
  });
  ids[`pay_${key}`] = p.id;
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1 FROM "Refund" LIMIT 1`;
    dbAvailable = true;
  } catch {
    console.warn('refunds.integration: database unreachable (or MR-7 not migrated), skipping');
    return;
  }
  const account = (name: string) =>
    prisma.account.create({ data: { displayName: `MR7 ${name}`, email: `mr7-${name}-${tag}@example.test`, passwordHash: 'x', profileSlug: `mr7-${name}-${tag}` } });
  const [a, b, f] = await Promise.all([account('a'), account('b'), account('fan')]);
  Object.assign(ids, { A: a.id, B: b.id, F: f.id });
  const w = await prisma.work.create({ data: { slug: `mr7-w-${tag}`, title: 'Lames de Brume MR7', genre: 'Seinen', publishedAt: new Date() } });
  ids.W = w.id;
  await prisma.workCreator.createMany({
    data: [
      { workId: w.id, accountId: a.id, role: 'scenariste', groupRole: 'leader', sharePct: 100 },
      { workId: w.id, accountId: b.id, role: 'dessinateur', order: 1, sharePct: 0 },
    ],
  });
  ids.v1 = (await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: w.id, version: 1, shares: [{ accountId: a.id, pct: 60 }, { accountId: b.id, pct: 40 }], createdAt: ago(30) } })).id;
  await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: w.id, version: 2, shares: [{ accountId: a.id, pct: 100 }], createdAt: ago(1) } });
  for (const key of ['p1', 'p2', 'p3']) {
    ids[`don_${key}`] = (await prisma.donation.create({ data: { donorId: f.id, scope: 'project', scopeId: w.id, amountCents: 100, status: 'paid', paidAt: ago(10) } })).id;
  }
  await payment('p1', 1001);
  await payment('p2', 2000);
  await payment('p3', 5000);
});

afterAll(async () => {
  for (const c of cleanups) await c().catch(() => undefined);
  if (dbAvailable && ids.A) {
    const accounts = [ids.A, ids.B, ids.F];
    await prisma.payout.deleteMany({ where: { creatorId: { in: accounts } } }); // items cascade
    await prisma.refund.deleteMany({ where: { payment: { payerId: ids.F } } });
    await prisma.dispute.deleteMany({ where: { payment: { payerId: ids.F } } }); // AD-12: the dispute events' worklist rows
    await prisma.payment.deleteMany({ where: { payerId: ids.F } });
    await prisma.earning.deleteMany({ where: { scopeId: ids.W } });
    await prisma.donation.deleteMany({ where: { donorId: ids.F } });
    await prisma.paymentEvent.deleteMany({ where: { eventId: { startsWith: `evt_mr7_${tag}` } } });
    await prisma.revenueSplit.deleteMany({ where: { scopeId: ids.W } });
    await prisma.workCreator.deleteMany({ where: { workId: ids.W } });
    await prisma.work.deleteMany({ where: { id: ids.W } });
    await prisma.account.deleteMany({ where: { id: { in: accounts } } });
  }
  await prisma.$disconnect();
});

async function refund(key: string, amountCents?: number) {
  const r = await prisma.$transaction((tx) => openRefund(tx, ids[`pay_${key}`], { reason: 'admin', amountCents }));
  await prisma.$transaction((tx) => settleRefund(tx, r.id, `re_mr7_${key}_${tag}`, new Date()));
  ids[`${key}_rev`] = (await prisma.earning.findUniqueOrThrow({ where: { providerRef: `re_mr7_${key}_${tag}` } })).id;
  return r;
}

describe('MR-7 clawback: a refund reverses the earning against the SAME split version', () => {
  it('a full refund of a share still unpaid cancels it, for every payee of the version recorded on the earning (not the live split)', async () => {
    if (!dbAvailable) return;
    expect(sum(await sharesOf('A', 'p1'))).toBe(601); // 60 % of 1001, the remainder cent to the larger remainder
    expect(sum(await sharesOf('B', 'p1'))).toBe(400);
    await refund('p1');
    expect(sum(await sharesOf('A', 'p1'))).toBe(0);
    expect(sum(await sharesOf('B', 'p1'))).toBe(0);
    const pay = await prisma.payment.findUniqueOrThrow({ where: { id: ids.pay_p1 } });
    expect(pay).toMatchObject({ status: 'refunded', refundedCents: 1001 });
    const rev = await prisma.earning.findUniqueOrThrow({ where: { id: ids.p1_rev } });
    expect(rev).toMatchObject({ amountCents: -1001, splitId: ids.v1, reversesId: ids.p1, reason: 'refund', scope: 'project', scopeId: ids.W });
  });

  it('a share already PAID OUT becomes a negative item deducted from that payee\'s next payout, never from another member', async () => {
    if (!dbAvailable) return;
    // A is paid its share of P2 (and P3) first.
    const first = await prisma.$transaction((tx) => createPayout(tx, ids.A, { destinationRef: null }));
    expect(first!.grossCents).toBe(1200 + 3000);
    await prisma.payout.update({ where: { id: first!.id }, data: { status: 'paid', paidAt: new Date() } });

    await refund('p2', 500); // 60 % of it is A's (300), 40 % B's (200)
    const a = await sharesOf('A', 'p2');
    expect(a).toEqual([expect.objectContaining({ earningId: ids.p2_rev, cents: -300 })]);
    // B's share was never paid: it is cancelled in part, B's balance only ever moves by B's own part.
    expect(sum(await sharesOf('B', 'p2'))).toBe(800 - 200);
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: ids.pay_p2 } })).toMatchObject({ status: 'partially_refunded', refundedCents: 500 });

    // The negative item is available at once (its earning was), so it cannot be outrun by a withdrawal.
    expect((await unpaidShares(prisma as never, ids.A, new Date())).find((r) => r.earningId === ids.p2_rev)?.cents).toBe(-300);
    // Alone it keeps A under the minimum: nothing is paid, the debt carries over.
    expect(await prisma.$transaction((tx) => createPayout(tx, ids.A, { destinationRef: null }))).toBeNull();

    // A earns again: the next payout nets the negative item.
    const later = await prisma.earning.create({
      data: { kind: 'donation', scope: 'project', scopeId: ids.W, amountCents: 3000, earnedAt: ago(9), providerRef: `pi_mr7_later_${tag}`, splitId: ids.v1 },
    });
    const next = await prisma.$transaction((tx) => createPayout(tx, ids.A, { destinationRef: null }));
    expect(next!.grossCents).toBe(1800 - 300);
    const items = await prisma.payoutItem.findMany({ where: { payoutId: next!.id }, orderBy: { amountCents: 'asc' } });
    expect(items.map((i) => [i.earningId, i.amountCents])).toEqual([
      [ids.p2_rev, -300],
      [later.id, 1800],
    ]);
  });

  it('a refund is capped at what is left (the settled and the open ones counted)', async () => {
    if (!dbAvailable) return;
    await expect(prisma.$transaction((tx) => openRefund(tx, ids.pay_p1, { reason: 'admin' }))).rejects.toBeInstanceOf(ConflictException);
    const open = await prisma.$transaction((tx) => openRefund(tx, ids.pay_p2, { reason: 'admin', amountCents: 1000 }));
    await expect(prisma.$transaction((tx) => openRefund(tx, ids.pay_p2, { reason: 'admin', amountCents: 501 }))).rejects.toThrow('Le remboursement doit être compris entre 0,01 € et 5,00 €.');
    await prisma.refund.update({ where: { id: open.id }, data: { status: 'failed' } });
  });

  it('the refund job with the local fake: asked once, settled in one transaction, idempotent on a second run', async () => {
    if (!dbAvailable) return;
    const r = await prisma.$transaction((tx) => openRefund(tx, ids.pay_p3, { reason: 'admin', amountCents: 1000 }));
    expect(await executeRefund({ prisma: prisma as never, provider: fake, redis: redis as never }, r.id)).toBe('succeeded');
    expect(await executeRefund({ prisma: prisma as never, provider: fake, redis: redis as never }, r.id)).toBe('skipped');
    expect(await prisma.refund.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ status: 'succeeded', providerRef: `re_sim_${r.id}` });
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: ids.pay_p3 } })).toMatchObject({ status: 'partially_refunded', refundedCents: 1000 });
    expect(await prisma.earning.count({ where: { reversesId: ids.p3 } })).toBe(1);
  });
});

describe('MR-7 receipt numbers: sequential and gap-free', () => {
  const invoice = (n: number) => ({
    id: `evt_mr7_${tag}_${n}`,
    type: 'checkout.session.completed',
    created: Math.floor(Date.now() / 1000),
    data: { object: { id: `cs_mr7_${tag}_${n}`, mode: 'payment', payment_status: 'paid', amount_total: 300, currency: 'eur', metadata: { donationId: ids[`seq_${n}`] }, payment_intent: `pi_mr7_seq_${n}_${tag}` } },
  });

  it('concurrent payments take consecutive numbers, and a rolled-back one gives its number back', async () => {
    if (!dbAvailable) return;
    for (const n of [1, 2, 3, 4]) {
      ids[`seq_${n}`] = (await prisma.donation.create({ data: { donorId: ids.F, scope: 'project', scopeId: ids.W, amountCents: 300 } })).id;
    }
    const before = (await prisma.$queryRaw<{ value: number }[]>`SELECT value FROM "ReceiptCounter" WHERE id = 1`)[0].value;
    // One transaction fails AFTER taking its number: rolled back, number returned.
    await expect(
      prisma.$transaction(async (tx) => {
        await applyPaymentEvent(tx, invoice(4) as never);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await Promise.all([1, 2, 3].map((n) => prisma.$transaction((tx) => applyPaymentEvent(tx, invoice(n) as never))));
    const numbers = (await prisma.payment.findMany({ where: { refId: { in: [1, 2, 3].map((n) => ids[`seq_${n}`]) } }, select: { receiptNumber: true } }))
      .map((p) => p.receiptNumber!)
      .sort((x, y) => x - y);
    // Other streams share this database: the three are consecutive unless another payment slipped in between.
    expect(numbers.length).toBe(3);
    expect(new Set(numbers).size).toBe(3);
    expect(numbers[0]).toBeGreaterThan(before);
    const taken = await prisma.payment.count({ where: { receiptNumber: { gt: before, lte: numbers[2] } } });
    expect(taken).toBe(numbers[2] - before); // no number in between is missing
  });
});

describe('MR-7 re-drive: a refund whose job was lost or dead-lettered is queued again', () => {
  it('a pending refund past its job\'s retries is re-queued under a fresh key, once per sweep; a finished one never', async () => {
    if (!dbAvailable) return;
    const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const stale = await prisma.refund.create({ data: { paymentId: ids.pay_p3, amountCents: 100, reason: 'admin', createdAt: new Date(Date.now() - 2 * 3600_000) } });
    const fresh = await prisma.refund.create({ data: { paymentId: ids.pay_p3, amountCents: 100, reason: 'admin' } });
    const done = await prisma.refund.create({ data: { paymentId: ids.pay_p3, amountCents: 100, reason: 'admin', status: 'failed', createdAt: new Date(Date.now() - 2 * 3600_000) } });
    const only = { eventIds: [], payoutIds: [], refundIds: [stale.id, fresh.id, done.id] };
    expect(await redriveMoney(prisma as never, queue as never, only)).toEqual({ events: 0, payouts: 0, refunds: 1 });
    expect(queue.enqueue).toHaveBeenCalledWith('payouts', 'refund', { refundId: stale.id }, expect.objectContaining({ idempotencyKey: `refund-${stale.id}-redrive-1` }));
    expect(await redriveMoney(prisma as never, queue as never, only)).toEqual({ events: 0, payouts: 0, refunds: 0 });
    await prisma.refund.updateMany({ where: { id: { in: [stale.id, fresh.id] } }, data: { status: 'failed' } });
  });
});

describe('MR-7 « Mes paiements »: the payer\'s own history, receipts and refund requests', () => {
  const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  const email = { send: jest.fn().mockResolvedValue(undefined) };
  const actionLog = { record: jest.fn().mockResolvedValue(undefined) };
  const svc = () => new RefundsService(prisma as never, queue as never, notifications as never, email as never, actionLog as never);

  async function paid(key: string, payer: string, daysAgo: number, status = 'paid') {
    const don = await prisma.donation.create({ data: { donorId: payer, scope: 'project', scopeId: ids.W, amountCents: 500, status: status === 'failed' ? 'failed' : 'paid', paidAt: ago(daysAgo) } });
    const number = status === 'failed' ? null : (await prisma.$queryRaw<{ value: number }[]>`UPDATE "ReceiptCounter" SET value = value + 1 WHERE id = 1 RETURNING value`)[0].value;
    const p = await prisma.payment.create({
      data: {
        payerId: payer, kind: 'donation', refId: don.id, scope: 'project', scopeId: ids.W, amountCents: 500, status, receiptNumber: number,
        providerRef: `pi_mr7_${key}_${tag}`, paymentIntentRef: `pi_mr7_${key}_${tag}`, paidAt: status === 'failed' ? null : ago(daysAgo), createdAt: ago(daysAgo),
        description: 'Don : Lames de Brume MR7', issuer: RECEIPT_ISSUER, legalUrl: 'http://localhost:3000/mentions-legales',
      },
    });
    ids[key] = p.id;
  }

  beforeAll(async () => {
    if (!dbAvailable) return;
    ids.G = (await prisma.account.create({ data: { displayName: 'MR7 other', email: `mr7-g-${tag}@example.test`, passwordHash: 'x', profileSlug: `mr7-g-${tag}` } })).id;
    await paid('recent', ids.F, 2);
    await paid('old', ids.F, 20);
    await paid('failed', ids.F, 1, 'failed');
    await paid('theirs', ids.G, 1);
  });
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.refund.deleteMany({ where: { payment: { payerId: ids.G } } });
    await prisma.refundRequest.deleteMany({ where: { payment: { payerId: { in: [ids.F, ids.G] } } } });
    await prisma.payment.deleteMany({ where: { payerId: ids.G } });
    await prisma.donation.deleteMany({ where: { donorId: ids.G } });
    await prisma.account.deleteMany({ where: { id: ids.G } });
  });
  beforeEach(() => [queue.enqueue, notifications.create, email.send, actionLog.record].forEach((m) => m.mockClear()));

  it('GET /me/payments: mine only, newest first, keyset pages; each row says what it was for, its receipt and whether a refund can be asked', async () => {
    if (!dbAvailable) return;
    const first = await svc().list(ids.F, {}, 2);
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toEqual(expect.any(String));
    const all = [...first.items];
    for (let cursor = first.nextCursor; cursor; ) {
      const next = await svc().list(ids.F, { cursor }, 2);
      all.push(...next.items);
      cursor = next.nextCursor;
    }
    expect(all.map((p) => p.id)).not.toContain(ids.theirs);
    expect(all.map((p) => p.createdAt)).toEqual([...all.map((p) => p.createdAt)].sort().reverse()); // newest first
    expect(all.map((p) => p.id).indexOf(ids.failed)).toBeLessThan(all.map((p) => p.id).indexOf(ids.recent));
    const byId = new Map(all.map((p) => [p.id, p]));
    expect(byId.get(ids.recent)).toMatchObject({ kind: 'donation', recipient: 'Lames de Brume MR7', amountCents: 500, status: 'paid', refundable: true, receiptNumber: expect.stringMatching(/^EP-\d{6}$/), refundRequest: null });
    expect(byId.get(ids.old)).toMatchObject({ status: 'paid', refundable: false }); // past the 14 days
    expect(byId.get(ids.failed)).toMatchObject({ status: 'failed', refundable: false, receiptNumber: null });
    expect(byId.get(ids.pay_p1)).toMatchObject({ status: 'refunded', refundedCents: 1001, refundable: false });
    await expect(svc().list(ids.F, { cursor: '2026-13-45T00:00:00.000Z~0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' })).rejects.toThrow('Curseur de pagination invalide.');
  });

  it('POST …/refund-request: a pending request, logged (AD-10); the row reads « Remboursement demandé »; one open request per payment', async () => {
    if (!dbAvailable) return;
    const row = await svc().requestRefund(ids.F, ids.recent, { reason: 'paid_by_mistake', details: 'Deux fois le même don.' }, { ip: '127.0.0.1', userAgent: 'jest' });
    expect(row).toMatchObject({ status: 'refund_requested', refundable: false, refundRequest: { reason: 'paid_by_mistake', details: 'Deux fois le même don.', status: 'pending' } });
    expect(actionLog.record).toHaveBeenCalledWith({ actorId: ids.F, action: 'refund_requested', targetType: 'payment', targetId: ids.recent, metadata: { reason: 'paid_by_mistake' }, ip: '127.0.0.1', userAgent: 'jest' });
    await expect(svc().requestRefund(ids.F, ids.recent, { reason: 'other' })).rejects.toThrow('Une demande de remboursement est déjà en cours pour ce paiement.');
    // The partial unique index is the real guard (a request racing past the read).
    await expect(prisma.refundRequest.create({ data: { paymentId: ids.recent, requesterId: ids.F, reason: 'other' } })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('…refused outside the rules, enforced here whatever the page shows: 14 days, a failed or refunded payment, someone else\'s (404)', async () => {
    if (!dbAvailable) return;
    await expect(svc().requestRefund(ids.F, ids.old, { reason: 'other' })).rejects.toThrow('Le délai de 14 jours pour demander un remboursement est dépassé.');
    await expect(svc().requestRefund(ids.F, ids.failed, { reason: 'other' })).rejects.toThrow("Ce paiement n'a pas abouti : il n'y a rien à rembourser.");
    await expect(svc().requestRefund(ids.F, ids.pay_p1, { reason: 'other' })).rejects.toThrow('Ce paiement est déjà remboursé.');
    await expect(svc().requestRefund(ids.F, ids.theirs, { reason: 'other' })).rejects.toThrow('Paiement introuvable.');
  });

  it('GET …/receipt: a PDF of my own paid payment, named by its number; none for a failed one or someone else\'s', async () => {
    if (!dbAvailable) return;
    const { fileName, pdf } = await svc().receipt(ids.F, ids.recent);
    expect(fileName).toMatch(/^recu-EP-\d{6}\.pdf$/);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdfText(pdf);
    expect(text).toContain(fileName.slice(5, 14)); // the number
    // No VAT computed: the amount paid, never a « TTC » claim (fix round 1).
    expect(text).toContain('Montant payé : 5,00 €');
    expect(text).not.toContain('TTC');
    expect(text).toContain('Don : Lames de Brume MR7');
    expect(text).not.toContain('MR7 fan'); // no payer name on a receipt (fix round 1)
    expect(pdf.toString('latin1')).toMatch(/%%EOF\s*$/);
    await expect(svc().receipt(ids.F, ids.failed)).rejects.toThrow('Reçu introuvable.');
    await expect(svc().receipt(ids.F, ids.theirs)).rejects.toThrow('Reçu introuvable.');
  });

  it('AD-12 seam: approving opens the refund (the remainder by default) and queues it; the payer is told; a decision is made once', async () => {
    if (!dbAvailable) return;
    const request = await prisma.refundRequest.findFirstOrThrow({ where: { paymentId: ids.recent, status: 'pending' } });
    const refund = await svc().decide(request.id, ids.A, { approve: true });
    expect(refund).toMatchObject({ paymentId: ids.recent, amountCents: 500, reason: 'request', requestId: request.id, actorId: ids.A, status: 'pending' });
    expect(await prisma.refundRequest.findUniqueOrThrow({ where: { id: request.id } })).toMatchObject({ status: 'approved', decidedById: ids.A, decidedAt: expect.any(Date) });
    expect(queue.enqueue).toHaveBeenCalledWith('payouts', 'refund', { refundId: refund!.id }, expect.objectContaining({ idempotencyKey: `refund-${refund!.id}` }));
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: ids.F, type: 'payment', refId: ids.recent, message: expect.stringContaining('5,00 €') }));
    expect(email.send).toHaveBeenCalledWith('refund_update', `mr7-fan-${tag}@example.test`, expect.objectContaining({ displayName: 'MR7 fan', notice: expect.stringContaining('est acceptée') }));
    await expect(svc().decide(request.id, ids.A, { approve: false, note: 'Non.' })).rejects.toThrow('Cette demande a déjà été traitée.');
    await prisma.refund.update({ where: { id: refund!.id }, data: { status: 'failed' } });
  });

  it('AD-12 seam: a staff refund needs its motif, is capped like any refund, queued, and the payer told why', async () => {
    if (!dbAvailable) return;
    await expect(svc().refundPayment(ids.old, ids.A, { note: ' ' })).rejects.toThrow('Le motif du remboursement est obligatoire.');
    await expect(svc().refundPayment(ids.old, ids.A, { amountCents: 501, note: 'Geste commercial' })).rejects.toThrow('Le remboursement doit être compris entre 0,01 € et 5,00 €.');
    const refund = await svc().refundPayment(ids.old, ids.A, { amountCents: 200, note: 'Geste commercial' });
    expect(refund).toMatchObject({ paymentId: ids.old, amountCents: 200, reason: 'admin', actorId: ids.A, status: 'pending' });
    expect(queue.enqueue).toHaveBeenCalledWith('payouts', 'refund', { refundId: refund.id }, expect.anything());
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: ids.F, type: 'payment', message: expect.stringMatching(/2,00 € : Geste commercial$/) }));
    await prisma.refund.update({ where: { id: refund.id }, data: { status: 'failed' } });
  });

  it('AD-12 seam: a refusal needs its motif, which the payer receives', async () => {
    if (!dbAvailable) return;
    await prisma.refundRequest.deleteMany({ where: { paymentId: ids.theirs } });
    const request = await prisma.refundRequest.create({ data: { paymentId: ids.theirs, requesterId: ids.G, reason: 'wrong_amount' } });
    await expect(svc().decide(request.id, ids.A, { approve: false, note: '  ' })).rejects.toThrow('Le motif du refus est obligatoire.');
    expect(await svc().decide(request.id, ids.A, { approve: false, note: 'Le montant correspond au palier choisi.' })).toBeNull();
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: ids.G, message: expect.stringContaining('Le montant correspond au palier choisi.') }));
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('fix round 1 abuse limits: a new request on a refused payment waits 30 days; at most 5 open requests per account', async () => {
    if (!dbAvailable) return;
    // G's request on « theirs » was refused just now (the test above).
    await expect(svc().requestRefund(ids.G, ids.theirs, { reason: 'other' })).rejects.toThrow(/Une nouvelle demande sur ce paiement sera possible le /);
    expect((await svc().list(ids.G, {})).items.find((p) => p.id === ids.theirs)).toMatchObject({ refundable: false });

    for (const k of [1, 2, 3, 4, 5, 6]) await paid(`cap${k}`, ids.G, 1);
    for (const k of [1, 2, 3, 4, 5]) await svc().requestRefund(ids.G, ids[`cap${k}`], { reason: 'other' });
    await expect(svc().requestRefund(ids.G, ids.cap6, { reason: 'other' })).rejects.toThrow("Vous avez déjà 5 demandes de remboursement en attente : attendez la réponse de l'équipe.");
    expect((await svc().list(ids.G, {})).items.find((p) => p.id === ids.cap6)).toMatchObject({ refundable: false });
  });
});

describe('MR-7 × F-14: a first payment to a page or work nobody is left to receive is refunded in full', () => {
  const at = () => Math.floor(Date.now() / 1000);
  const firstInvoice = (key: string, sub: { id: string; tierId: string }) => ({
    id: `evt_mr7_${tag}_${key}`,
    type: 'invoice.paid',
    created: at(),
    data: {
      object: {
        id: `in_mr7_${key}_${tag}`,
        amount_paid: 400,
        currency: 'eur',
        parent: { subscription_details: { subscription: `sub_sim_${key}_${tag}`, metadata: { subscriptionId: sub.id, tierId: sub.tierId } } },
        lines: { data: [{ period: { end: at() + 30 * 86_400 } }] },
      },
    },
  });

  async function pending(scope: 'profile' | 'project', scopeId: string) {
    const tier = await prisma.supportTier.create({ data: { scope, scopeId, name: 'Lecture', priceCents: 400 } });
    const sub = await prisma.subscription.create({ data: { supporterId: ids.F, scope, scopeId, tierId: tier.id, status: 'pending' } });
    return { id: sub.id, tierId: tier.id };
  }

  afterAll(async () => {
    if (!dbAvailable) return;
    const subs = (await prisma.subscription.findMany({ where: { supporterId: ids.F }, select: { id: true } })).map((s) => s.id);
    await prisma.refund.deleteMany({ where: { payment: { refId: { in: subs } } } });
    await prisma.dispute.deleteMany({ where: { payment: { refId: { in: subs } } } });
    await prisma.payment.deleteMany({ where: { refId: { in: subs } } });
    await prisma.earning.deleteMany({ where: { subscriptionId: { in: subs } } });
    await prisma.subscription.deleteMany({ where: { id: { in: subs } } });
    await prisma.supportTier.deleteMany({ where: { scopeId: { in: [ids.X, ids.W2, ids.Y].filter(Boolean) } } });
    await prisma.revenueSplit.deleteMany({ where: { scopeId: { in: [ids.X, ids.W2, ids.Y].filter(Boolean) } } });
    await prisma.workCreator.deleteMany({ where: { workId: ids.W2 } });
    await prisma.work.deleteMany({ where: { id: ids.W2 } });
    await prisma.account.deleteMany({ where: { id: { in: [ids.X, ids.Y].filter(Boolean) } } });
  });

  it('an erased creator\'s page: the subscription stops with no access, the payment is refunded (its subscription ended at the provider), the tombstone keeps nothing', async () => {
    if (!dbAvailable) return;
    ids.X = (await prisma.account.create({ data: { displayName: 'Utilisateur supprimé', email: `mr7-x-${tag}@example.test`, passwordHash: 'x', profileSlug: `mr7-x-${tag}`, deletedAt: ago(1) } })).id;
    const sub = await pending('profile', ids.X);
    const notices = await prisma.$transaction((tx) => applyPaymentEvent(tx, firstInvoice('x', sub) as never));
    expect(notices).toEqual([{ kind: 'closed_refund', refundId: expect.any(String), paymentId: expect.any(String) }]);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(row.status).toBe('cancelled');
    expect(row.currentPeriodEnd!.getTime()).toBeLessThanOrEqual(Date.now()); // no access
    const [{ refundId, paymentId }] = notices as { refundId: string; paymentId: string }[];
    expect(await prisma.refund.findUniqueOrThrow({ where: { id: refundId } })).toMatchObject({ reason: 'closed', amountCents: 400, status: 'pending' });

    const provider = { refund: fake.refund, cancelSubscription: jest.fn().mockResolvedValue(undefined) };
    expect(await executeRefund({ prisma: prisma as never, provider: provider as never, redis: redis as never }, refundId)).toBe('succeeded');
    expect(provider.cancelSubscription).toHaveBeenCalledWith(`sub_sim_x_${tag}`, { atPeriodEnd: false });
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({ status: 'refunded', refundedCents: 400 });
    expect(sum(await unpaidShares(prisma as never, ids.X))).toBe(0); // money never accrues to a tombstone
  });

  it('a work with no live member left (its last member erased, or a removed collection): the same', async () => {
    if (!dbAvailable) return;
    const w2 = await prisma.work.create({ data: { slug: `mr7-w2-${tag}`, title: 'Collection retirée MR7', genre: 'Seinen' } });
    ids.W2 = w2.id;
    await prisma.workCreator.create({ data: { workId: w2.id, accountId: ids.A, role: 'dessinateur', sharePct: 0, retiredAt: ago(1) } });
    await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: w2.id, version: 1, shares: [{ accountId: ids.A, pct: 100 }], createdAt: ago(20) } });
    const sub = await pending('project', w2.id);
    const notices = await prisma.$transaction((tx) => applyPaymentEvent(tx, firstInvoice('w2', sub) as never));
    expect(notices.map((n) => n.kind)).toEqual(['closed_refund']);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).status).toBe('cancelled');
  });

  it('MR-7 carry (removed collection): a subscription still renewing at the provider: the charge is refunded and the row stops', async () => {
    if (!dbAvailable) return;
    const tier = await prisma.supportTier.findFirstOrThrow({ where: { scopeId: ids.W2 } });
    const startedAt = ago(40);
    const sub = await prisma.subscription.create({
      data: { supporterId: ids.F, scope: 'project', scopeId: ids.W2, tierId: tier.id, status: 'active', providerRef: `sub_sim_renew_${tag}`, startedAt, currentPeriodEnd: ago(1) },
    });
    const at = Math.floor(Date.now() / 1000);
    const renewal = {
      id: `evt_mr7_${tag}_renew`,
      type: 'invoice.paid',
      created: at,
      data: { object: { id: `in_mr7_renew_${tag}`, amount_paid: 400, currency: 'eur', parent: { subscription_details: { subscription: `sub_sim_renew_${tag}`, metadata: { subscriptionId: sub.id, tierId: tier.id } } }, lines: { data: [{ period: { end: at + 30 * 86_400 } }] } } },
    };
    const notices = await prisma.$transaction((tx) => applyPaymentEvent(tx, renewal as never));
    expect(notices.map((n) => n.kind)).toEqual(['closed_refund']);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(row).toMatchObject({ status: 'cancelled', startedAt }); // its history kept
    expect(row.currentPeriodEnd!.getTime()).toBeLessThanOrEqual(Date.now()); // the refunded month gives no access
  });

  it('MR-7 fix round 1: a charge made BEFORE the page closed, applied after (queue lag, re-drive), is not refunded: the creator earned it', async () => {
    if (!dbAvailable) return;
    const y = await prisma.account.create({ data: { displayName: 'MR7 late', email: `mr7-y-${tag}@example.test`, passwordHash: 'x', profileSlug: `mr7-y-${tag}`, deletedAt: new Date() } });
    ids.Y = y.id;
    const tier = await prisma.supportTier.create({ data: { scope: 'profile', scopeId: y.id, name: 'Lecture', priceCents: 400 } });
    const sub = await prisma.subscription.create({ data: { supporterId: ids.F, scope: 'profile', scopeId: y.id, tierId: tier.id, status: 'pending' } });
    const charged = Math.floor(Date.now() / 1000) - 3600; // an hour before the erasure
    const ev = {
      id: `evt_mr7_${tag}_late`, type: 'invoice.paid', created: charged,
      data: { object: { id: `in_mr7_late_${tag}`, amount_paid: 400, currency: 'eur', parent: { subscription_details: { subscription: `sub_sim_late_${tag}`, metadata: { subscriptionId: sub.id, tierId: tier.id } } }, lines: { data: [{ period: { end: charged + 30 * 86_400 } }] } } },
    };
    const notices = await prisma.$transaction((tx) => applyPaymentEvent(tx, ev as never));
    expect(notices.map((n) => n.kind)).not.toContain('closed_refund');
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).status).toBe('active');
  });

  it('a page with someone to receive it is untouched: active, a receipt, no refund', async () => {
    if (!dbAvailable) return;
    const sub = await pending('project', ids.W);
    const notices = await prisma.$transaction((tx) => applyPaymentEvent(tx, firstInvoice('w', sub) as never));
    expect(notices.map((n) => n.kind)).toEqual(['receipt', 'subscription']);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).status).toBe('active');
  });
});


describe('MR-7 fix round 1: a subscription charge knows its provider payment; disputes and dashboard refunds reach it', () => {
  const t = () => Math.floor(Date.now() / 1000);
  let n = 0;
  const payers: string[] = [];
  async function subscriptionCharge(cents: number, hints: { paymentIntentRef?: string | null }) {
    n += 1;
    // One payer per charge: one active subscription per supporter and page (partial unique index).
    const payer = await prisma.account.create({ data: { displayName: `MR7 sc${n}`, email: `mr7-sc${n}-${tag}@example.test`, passwordHash: 'x', profileSlug: `mr7-sc${n}-${tag}` } });
    payers.push(payer.id);
    const tier = await prisma.supportTier.create({ data: { scope: 'project', scopeId: ids.W, name: `Palier ${n}`, priceCents: cents } });
    const sub = await prisma.subscription.create({ data: { supporterId: payer.id, scope: 'project', scopeId: ids.W, tierId: tier.id, status: 'pending', withdrawalWaivedAt: ago(0.01) } });
    const event = {
      id: `evt_mr7_${tag}_sc${n}`,
      type: 'invoice.paid',
      created: t(),
      data: { object: { id: `in_mr7_sc${n}_${tag}`, amount_paid: cents, currency: 'eur', parent: { subscription_details: { subscription: `sub_sim_sc${n}_${tag}`, metadata: { subscriptionId: sub.id, tierId: tier.id } } }, lines: { data: [{ period: { end: t() + 30 * 86_400 } }] } } },
    };
    await prisma.$transaction((tx) => applyPaymentEvent(tx, event as never, hints));
    const payment = await prisma.payment.findUniqueOrThrow({ where: { providerRef: event.data.object.id } });
    return { payment, sub, tier };
  }
  const dispute = (id: string, type: string, pi: string, amount: number, status = 'needs_response') => ({
    id: `evt_mr7_${tag}_${id}_${type}`,
    type,
    created: t(),
    data: { object: { id: `dp_${id}_${tag}`, object: 'dispute', amount, currency: 'eur', status, payment_intent: pi } },
  });

  afterAll(async () => {
    if (!dbAvailable) return;
    const subs = (await prisma.subscription.findMany({ where: { supporterId: { in: [ids.F, ...payers] }, scopeId: ids.W }, select: { id: true } })).map((s) => s.id);
    await prisma.refund.deleteMany({ where: { payment: { refId: { in: subs } } } });
    await prisma.dispute.deleteMany({ where: { payment: { refId: { in: subs } } } });
    await prisma.payment.deleteMany({ where: { refId: { in: subs } } });
    await prisma.earning.deleteMany({ where: { subscriptionId: { in: subs } } });
    await prisma.subscription.deleteMany({ where: { id: { in: subs } } });
    await prisma.supportTier.deleteMany({ where: { scopeId: ids.W } });
    await prisma.account.deleteMany({ where: { id: { in: payers } } });
  });

  it('the charge records its payment intent; a dispute on it is HELD, then a lost one becomes the payer\'s refund (nothing mocked)', async () => {
    if (!dbAvailable) return;
    const { payment, sub } = await subscriptionCharge(1200, { paymentIntentRef: `pi_sc1_${tag}` });
    expect(payment.paymentIntentRef).toBe(`pi_sc1_${tag}`);
    expect(payment.withdrawalWaivedAt).toEqual(sub.withdrawalWaivedAt); // the waiver, on the payment's record too
    await prisma.$transaction((tx) => applyPaymentEvent(tx, dispute('a', 'charge.dispute.created', `pi_sc1_${tag}`, 1200) as never));
    expect(await prisma.earning.findUniqueOrThrow({ where: { providerRef: `dp_a_${tag}` } })).toMatchObject({ amountCents: -1200, reason: 'dispute', reversesId: payment.earningId });
    await prisma.$transaction((tx) => applyPaymentEvent(tx, dispute('a', 'charge.dispute.closed', `pi_sc1_${tag}`, 1200, 'lost') as never));
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({ status: 'refunded', refundedCents: 1200 });
    expect(await prisma.refund.findUniqueOrThrow({ where: { providerRef: `dp_a_${tag}` } })).toMatchObject({ reason: 'dispute_lost', status: 'succeeded', amountCents: 1200 });
    expect(await prisma.earning.count({ where: { reversesId: payment.earningId } })).toBe(1); // the hold is the clawback, once
  });

  it('a payment whose provider payment was never linked is found through the invoice the worker resolved before the transaction', async () => {
    if (!dbAvailable) return;
    const { payment } = await subscriptionCharge(900, { paymentIntentRef: null });
    const ev = dispute('b', 'charge.dispute.created', `pi_sc2_${tag}`, 900);
    await prisma.$transaction((tx) => applyPaymentEvent(tx, ev as never, { invoiceRef: payment.providerRef }));
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({ paymentIntentRef: `pi_sc2_${tag}` });
    expect(await prisma.earning.findUnique({ where: { providerRef: `dp_b_${tag}` } })).toMatchObject({ amountCents: -900 });
  });

  it('a refund made at the provider\'s dashboard on a subscription invoice applies through the one machinery (reversal, receipt untouched)', async () => {
    if (!dbAvailable) return;
    const { payment } = await subscriptionCharge(600, { paymentIntentRef: null });
    const ev = { id: `evt_mr7_${tag}_dash`, type: 'refund.created', created: t(), data: { object: { id: `re_dash_${tag}`, amount: 600, status: 'succeeded', payment_intent: `pi_sc3_${tag}`, metadata: {} } } };
    await prisma.$transaction((tx) => applyPaymentEvent(tx, ev as never, { invoiceRef: payment.providerRef }));
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({ status: 'refunded', refundedCents: 600, paymentIntentRef: `pi_sc3_${tag}` });
    expect(await prisma.refund.findUniqueOrThrow({ where: { providerRef: `re_dash_${tag}` } })).toMatchObject({ reason: 'provider', status: 'succeeded' });
    expect(await prisma.earning.findUniqueOrThrow({ where: { providerRef: `re_dash_${tag}` } })).toMatchObject({ amountCents: -600, reversesId: payment.earningId });
  });

  it('a hold is capped at what is left once refunded (and logged); a dispute closed BEFORE its opening leaves nothing held for ever', async () => {
    if (!dbAvailable) return;
    const { payment } = await subscriptionCharge(1000, { paymentIntentRef: `pi_sc4_${tag}` });
    const r = await prisma.$transaction((tx) => openRefund(tx, payment.id, { reason: 'admin', amountCents: 400 }));
    await prisma.$transaction((tx) => settleRefund(tx, r.id, `re_sc4_${tag}`, new Date()));
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await prisma.$transaction((tx) => applyPaymentEvent(tx, dispute('c', 'charge.dispute.created', `pi_sc4_${tag}`, 1000) as never));
    expect((await prisma.earning.findUniqueOrThrow({ where: { providerRef: `dp_c_${tag}` } })).amountCents).toBe(-600);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`dispute dp_c_${tag}`));
    warn.mockRestore();

    // Re-driven out of order: « closed » (won) applied first, then « created ».
    const late = await subscriptionCharge(700, { paymentIntentRef: `pi_sc5_${tag}` });
    await prisma.$transaction((tx) => applyPaymentEvent(tx, dispute('d', 'charge.dispute.closed', `pi_sc5_${tag}`, 700, 'won') as never));
    await prisma.$transaction((tx) => applyPaymentEvent(tx, dispute('d', 'charge.dispute.created', `pi_sc5_${tag}`, 700) as never));
    const entries = await prisma.earning.findMany({ where: { reversesId: late.payment.earningId! }, select: { amountCents: true } });
    expect(entries.reduce((s, e) => s + e.amountCents, 0)).toBe(0); // held and released: nothing held for ever
  });
});

describe('MR-7 fix round 1: a receipt is frozen when issued; a refund gets its own credit note', () => {
  const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const svc = () => new RefundsService(prisma as never, queue as never, { create: jest.fn() } as never, { send: jest.fn() } as never, { record: jest.fn() } as never);

  it('the receipt keeps what was true when paid (names, issuer, link) whatever changes later; a refund never edits it', async () => {
    if (!dbAvailable) return;
    const donor = await prisma.account.create({ data: { displayName: 'MR7 frozen', email: `mr7-frozen-${tag}@example.test`, passwordHash: 'x', profileSlug: `mr7-frozen-${tag}` } });
    ids.FROZEN = donor.id;
    const don = await prisma.donation.create({ data: { donorId: donor.id, scope: 'project', scopeId: ids.W, amountCents: 800 } });
    cleanups.push(removeDonorFixture(donor.id, don.id));
    const at = Math.floor(Date.now() / 1000);
    const ev = { id: `evt_mr7_${tag}_frozen`, type: 'checkout.session.completed', created: at, data: { object: { id: `cs_mr7_frozen_${tag}`, mode: 'payment', payment_status: 'paid', amount_total: 800, currency: 'eur', metadata: { donationId: don.id }, payment_intent: `pi_mr7_frozen_${tag}` } } };
    await prisma.$transaction((tx) => applyPaymentEvent(tx, ev as never));
    const p = await prisma.payment.findUniqueOrThrow({ where: { providerRef: `pi_mr7_frozen_${tag}` } });
    expect(p).toMatchObject({ description: 'Don : Lames de Brume MR7', issuer: RECEIPT_ISSUER, legalUrl: expect.stringMatching(/\/mentions-legales$/), vatCents: null });

    await prisma.work.update({ where: { id: ids.W }, data: { title: 'Titre changé MR7' } });
    const r = await prisma.$transaction((tx) => openRefund(tx, p.id, { reason: 'admin', amountCents: 300 }));
    await prisma.$transaction((tx) => settleRefund(tx, r.id, `re_mr7_frozen_${tag}`, new Date()));
    const receipt = pdfText((await svc().receipt(donor.id, p.id)).pdf);
    expect(receipt).toContain('Don : Lames de Brume MR7');
    expect(receipt).not.toContain('Titre changé');
    expect(receipt).not.toContain('rembours'); // the refund is the credit note's, not the receipt's
    await prisma.work.update({ where: { id: ids.W }, data: { title: 'Lames de Brume MR7' } });

    // The credit note: its own number (its own gap-free sequence) and date, the receipt it relates to, the amount back.
    const refund = await prisma.refund.findUniqueOrThrow({ where: { id: r.id } });
    expect(refund.creditNoteNumber).toEqual(expect.any(Number));
    const { fileName, pdf } = await svc().creditNote(donor.id, p.id, r.id);
    expect(fileName).toMatch(/^avoir-AV-\d{6}\.pdf$/);
    const note = pdfText(pdf);
    expect(note).toContain(`Avoir n° AV-${String(refund.creditNoteNumber).padStart(6, '0')}`);
    expect(note).toContain(`EP-${String(p.receiptNumber).padStart(6, '0')}`);
    expect(note).toContain('Montant remboursé : 3,00 €');
    expect(note).not.toContain('MR7 frozen');
    await expect(svc().creditNote(ids.F, p.id, r.id)).rejects.toThrow('Avoir introuvable.');

    // A second refund: the next credit note number, no gap.
    const r2 = await prisma.$transaction((tx) => openRefund(tx, p.id, { reason: 'admin', amountCents: 100 }));
    await prisma.$transaction((tx) => settleRefund(tx, r2.id, `re_mr7_frozen2_${tag}`, new Date()));
    const second = await prisma.refund.findUniqueOrThrow({ where: { id: r2.id } });
    expect(await prisma.refund.count({ where: { creditNoteNumber: { gt: refund.creditNoteNumber!, lte: second.creditNoteNumber! } } })).toBe(second.creditNoteNumber! - refund.creditNoteNumber!);

    const row = (await svc().list(donor.id, {})).items[0];
    expect(row.creditNotes).toEqual([
      { refundId: r.id, number: `AV-${String(refund.creditNoteNumber).padStart(6, '0')}`, amountCents: 300, issuedAt: expect.any(String), status: 'issued' },
      { refundId: r2.id, number: `AV-${String(second.creditNoteNumber).padStart(6, '0')}`, amountCents: 100, issuedAt: expect.any(String), status: 'issued' },
    ]);
    expect(row.paidAt).toEqual(p.paidAt!.toISOString());

  });
});

describe('MR-7 fix round 1: partial refunds are allocated CUMULATIVELY against the original shares', () => {
  const g: Record<string, string> = {};
  afterAll(async () => {
    if (!dbAvailable || !g.w) return;
    await prisma.refund.deleteMany({ where: { paymentId: g.pay } });
    await prisma.payment.deleteMany({ where: { id: g.pay } });
    await prisma.earning.deleteMany({ where: { scopeId: g.w } });
    await prisma.donation.deleteMany({ where: { scopeId: g.w } });
    await prisma.revenueSplit.deleteMany({ where: { scopeId: g.w } });
    await prisma.workCreator.deleteMany({ where: { workId: g.w } });
    await prisma.work.deleteMany({ where: { id: g.w } });
    await prisma.account.deleteMany({ where: { id: { in: [g.a, g.b, g.c] } } });
  });

  it('three 1-cent refunds of a 100-cent gift split 33 / 33 / 34 take one cent from each payee, never three from the same one', async () => {
    if (!dbAvailable) return;
    const mk = (n: string) => prisma.account.create({ data: { displayName: `MR7 cum ${n}`, email: `mr7-cum-${n}-${tag}@example.test`, passwordHash: 'x', profileSlug: `mr7-cum-${n}-${tag}` } });
    const [a, b, c] = await Promise.all([mk('a'), mk('b'), mk('c')]);
    Object.assign(g, { a: a.id, b: b.id, c: c.id });
    const w = await prisma.work.create({ data: { slug: `mr7-cum-${tag}`, title: 'Partage MR7', genre: 'Seinen', publishedAt: new Date() } });
    g.w = w.id;
    await prisma.workCreator.createMany({ data: [a, b, c].map((x, i) => ({ workId: w.id, accountId: x.id, role: 'dessinateur', order: i, sharePct: [33, 33, 34][i] })) });
    const split = await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: w.id, version: 1, shares: [{ accountId: a.id, pct: 33 }, { accountId: b.id, pct: 33 }, { accountId: c.id, pct: 34 }], createdAt: ago(30) } });
    const don = await prisma.donation.create({ data: { donorId: ids.F, scope: 'project', scopeId: w.id, amountCents: 100, status: 'paid', paidAt: ago(10) } });
    const e = await prisma.earning.create({ data: { kind: 'donation', scope: 'project', scopeId: w.id, amountCents: 100, earnedAt: ago(10), providerRef: `pi_mr7_cum_${tag}`, donationId: don.id, splitId: split.id } });
    const [{ value }] = await prisma.$queryRaw<{ value: number }[]>`UPDATE "ReceiptCounter" SET value = value + 1 WHERE id = 1 RETURNING value`;
    const p = await prisma.payment.create({
      data: {
        payerId: ids.F, kind: 'donation', refId: don.id, scope: 'project', scopeId: w.id, amountCents: 100, status: 'paid', receiptNumber: value, providerRef: e.providerRef,
        earningId: e.id, paidAt: ago(10), createdAt: ago(10), description: 'Don : Partage MR7', issuer: RECEIPT_ISSUER,
      },
    });
    g.pay = p.id;
    for (const k of [1, 2, 3]) {
      const r = await prisma.$transaction((tx) => openRefund(tx, p.id, { reason: 'admin', amountCents: 1 }));
      await prisma.$transaction((tx) => settleRefund(tx, r.id, `re_mr7_cum${k}_${tag}`, new Date(Date.now() + k)));
    }
    const mine = async (who: string) => sum(await unpaidShares(prisma as never, who));
    // The gift's 100 cents: 33 / 33 / 34; three cents back: one from each (the allocation of 3, not three of 1).
    expect([await mine(a.id), await mine(b.id), await mine(c.id)]).toEqual([32, 32, 33]);

    // Fix round 2: an entry's allocation never moves once it exists (it may be paid out already): the window runs in
    // creation order (UUIDv7 ids), not by the time the provider reports, which a late event can set before an older one.
    const byEntry = async () => {
      const rows = await Promise.all([a, b, c].map((x) => unpaidShares(prisma as never, x.id)));
      return rows.map((r) => Object.fromEntries(r.map((x) => [x.earningId, x.cents])));
    };
    const before = await byEntry();
    const late = await prisma.$transaction((tx) => openRefund(tx, p.id, { reason: 'admin', amountCents: 1 }));
    await prisma.$transaction((tx) => settleRefund(tx, late.id, `re_mr7_cum_late_${tag}`, new Date(Date.now() - 3600_000))); // reported an hour earlier
    const after = await byEntry();
    for (const [i, entries] of before.entries()) for (const [id, cents] of Object.entries(entries)) expect(after[i][id]).toBe(cents);
  });
});

describe('MR-7 fix round 1: a refund the provider reports failed AFTER it succeeded is undone', () => {
  it('the payment is owed again (status, refunded amount), the payees\' shares come back; the payer is told (a notice)', async () => {
    if (!dbAvailable) return;
    const donor = await prisma.account.create({ data: { displayName: 'MR7 undo', email: `mr7-undo-${tag}@example.test`, passwordHash: 'x', profileSlug: `mr7-undo-${tag}` } });
    const don = await prisma.donation.create({ data: { donorId: donor.id, scope: 'project', scopeId: ids.W, amountCents: 1000 } });
    cleanups.push(removeDonorFixture(donor.id, don.id));
    const at = Math.floor(Date.now() / 1000);
    const paid = { id: `evt_mr7_${tag}_undo`, type: 'checkout.session.completed', created: at, data: { object: { id: `cs_mr7_undo_${tag}`, mode: 'payment', payment_status: 'paid', amount_total: 1000, currency: 'eur', metadata: { donationId: don.id }, payment_intent: `pi_mr7_undo_${tag}` } } };
    await prisma.$transaction((tx) => applyPaymentEvent(tx, paid as never));
    const p = await prisma.payment.findUniqueOrThrow({ where: { providerRef: `pi_mr7_undo_${tag}` } });
    const sharesBefore = sum(await unpaidShares(prisma as never, ids.A));
    const r = await prisma.$transaction((tx) => openRefund(tx, p.id, { reason: 'request' }));
    await prisma.$transaction((tx) => settleRefund(tx, r.id, `re_mr7_undo_${tag}`, new Date()));
    expect(sum(await unpaidShares(prisma as never, ids.A))).toBeLessThan(sharesBefore);

    const failed = { id: `evt_mr7_${tag}_undo_f`, type: 'refund.failed', created: at + 60, data: { object: { id: `re_mr7_undo_${tag}`, amount: 1000, status: 'failed', payment_intent: `pi_mr7_undo_${tag}`, metadata: { refundId: r.id } } } };
    const notices = await prisma.$transaction((tx) => applyPaymentEvent(tx, failed as never));
    expect(notices).toEqual([{ kind: 'refund_failed', refundId: r.id }]);
    expect(await prisma.refund.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ status: 'failed', failureCode: 'failed' });
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ status: 'paid', refundedCents: 0 });
    expect(sum(await unpaidShares(prisma as never, ids.A))).toBe(sharesBefore);
    // Applied once: a redelivery changes nothing more.
    await prisma.$transaction((tx) => applyPaymentEvent(tx, { ...failed, id: `${failed.id}_again` } as never));
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ refundedCents: 0 });
    // Fix round 2: its credit note was issued: it stays listed and downloadable, shown as cancelled.
    const svc = new RefundsService(prisma as never, { enqueue: jest.fn() } as never, { create: jest.fn() } as never, { send: jest.fn() } as never, { record: jest.fn() } as never);
    const row = (await svc.list(donor.id, {})).items.find((x) => x.id === p.id)!;
    expect(row.creditNotes).toEqual([expect.objectContaining({ refundId: r.id, status: 'cancelled' })]);
    expect((await svc.creditNote(donor.id, p.id, r.id)).fileName).toMatch(/^avoir-AV-\d{6}\.pdf$/);

  });
});
