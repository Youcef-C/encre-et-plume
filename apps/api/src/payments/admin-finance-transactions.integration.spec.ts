/**
 * AD-1 « Transactions » UNION query against a REAL Postgres (:5436; :5433 is another project's). Skips when
 * unreachable. Rows are tagged with a random id (the names carry it) and removed by tag.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { RECEIPT_ISSUER } from '@encre-et-plume/shared';
import { AdminFinanceService, TX_SPEC } from './admin-finance.service';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY);
const day = (d: number) => ago(d).toISOString().slice(0, 10);
const service = new AdminFinanceService(prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, { get: jest.fn().mockResolvedValue(null) } as never, {} as never);
const L = (filters: Record<string, string[]> = {}, over: object = {}) => ({ sort: TX_SPEC.defaultSort, dir: TX_SPEC.defaultDir, page: 1, size: 25, filters, ...over }) as never;
let dbAvailable = false;
const ids: Record<string, string> = {};

async function pay(k: string, amount: number, kind: string, days: number) {
  const [{ value }] = await prisma.$queryRaw<{ value: number }[]>`UPDATE "ReceiptCounter" SET value = value + 1 WHERE id = 1 RETURNING value`;
  const p = await prisma.payment.create({
    data: { payerId: ids.payer, kind: kind as never, refId: randomUUID(), scope: 'profile', scopeId: ids.creator, amountCents: amount, status: 'paid', receiptNumber: value, providerRef: `pi_tx_${k}_${tag}`, paidAt: ago(days), createdAt: ago(days), description: `Tx ${k}`, issuer: RECEIPT_ISSUER },
  });
  ids[k] = p.id;
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1 FROM "FinanceAudit" LIMIT 1`;
    dbAvailable = true;
  } catch {
    console.warn('admin-finance-transactions.integration: database unreachable, skipping');
    return;
  }
  const account = (name: string, who: string) => prisma.account.create({ data: { displayName: `${name} ${tag}`, email: `${who}-${tag}@example.test`, passwordHash: 'x', profileSlug: `${who}-${tag}` } });
  ids.payer = (await account('Zed Payeur', 'tx-payer')).id;
  ids.creator = (await account('Ada Créatrice', 'tx-creator')).id;
  await pay('p1', 1000, 'donation', 5);
  await pay('p3', 3000, 'subscription', 20);
  await pay('old', 9000, 'donation', 100);
  ids.refund = (await prisma.refund.create({ data: { paymentId: ids.p1, amountCents: 500, reason: 'admin', status: 'pending', createdAt: ago(3) } })).id;
  ids.payout = (
    await prisma.payout.create({ data: { creatorId: ids.creator, periodStart: ago(40), periodEnd: ago(11), grossCents: 8000, commissionCents: 640, vatCents: 128, netCents: 7232, status: 'paid', requestedAt: ago(10), paidAt: ago(10) } })
  ).id;
});

afterAll(async () => {
  if (dbAvailable && ids.payer) {
    await prisma.refund.deleteMany({ where: { payment: { payerId: ids.payer } } });
    await prisma.payment.deleteMany({ where: { payerId: ids.payer } });
    await prisma.payout.deleteMany({ where: { creatorId: ids.creator } });
    await prisma.account.deleteMany({ where: { id: { in: [ids.payer, ids.creator] } } });
  }
  await prisma.$disconnect();
});

const list = async (filters: Record<string, string[]> = {}, over: object = {}) => (await service.transactions(L(filters, { q: tag, ...over }))).items;

describe('AD-1 transactions UNION query on the database', () => {
  it('default: newest first, the 90-day window leaves the old payment out', async () => {
    if (!dbAvailable) return;
    expect((await list()).map((t) => t.id)).toEqual([ids.refund, ids.p1, ids.payout, ids.p3]);
  });

  it.each(['asc', 'desc'] as const)('every sort key orders correctly (%s), ties broken by id in the same direction', async (dir) => {
    if (!dbAvailable) return;
    const sign = dir === 'asc' ? 1 : -1;
    const key: Record<string, (t: Awaited<ReturnType<typeof list>>[number]) => string | number> = {
      date: (t) => t.at, amount: (t) => t.amountCents, type: (t) => t.type, status: (t) => t.status,
    };
    for (const sort of TX_SPEC.sorts) {
      const got = (await list({}, { sort, dir })).map((t) => t.id);
      const rows = await list();
      const want = [...rows].sort((a, b) => {
        const x = key[sort]!(a), y = key[sort]!(b);
        return sign * (x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      }).map((t) => t.id);
      expect(got).toEqual(want);
    }
  });

  it('q matches the payer (payments, refunds) or the creator paid out by name, and escapes LIKE wildcards', async () => {
    if (!dbAvailable) return;
    const payer = (await service.transactions(L({}, { q: `zed payeur ${tag}` }))).items.map((t) => t.id).sort();
    expect(payer).toEqual([ids.refund, ids.p1, ids.p3].sort());
    expect((await service.transactions(L({}, { q: `ADA créatrice ${tag}` }))).items.map((t) => t.id)).toEqual([ids.payout]);
    expect((await service.transactions(L({}, { q: `%${tag}%x` }))).items).toEqual([]);
    expect((await service.transactions(L({}, { q: `_ed payeur ${tag}` }))).items).toEqual([]);
  });

  it('ids restricts to the selection', async () => {
    if (!dbAvailable) return;
    const r = await service.transactions(L({}, { q: tag, ids: [ids.p3, ids.payout] }));
    expect(r.items.map((t) => t.id).sort()).toEqual([ids.p3, ids.payout].sort());
    expect(r.total).toBe(2);
  });

  it('atFrom and atTo bound the window; without atFrom the 90-day default applies even with atTo', async () => {
    if (!dbAvailable) return;
    expect((await list({ atTo: [day(7)] })).map((t) => t.id).sort()).toEqual([ids.payout, ids.p3].sort());
    expect((await list({ atFrom: [day(25)], atTo: [day(7)] })).map((t) => t.id).sort()).toEqual([ids.payout, ids.p3].sort());
    expect((await list({ atFrom: [day(15)], atTo: [day(7)] })).map((t) => t.id)).toEqual([ids.payout]);
    expect((await list({ atFrom: [day(120)] })).map((t) => t.id)).toContain(ids.old);
    expect((await list({ atTo: [day(50)] }))).toEqual([]); // the old payment is outside the default window
  });

  it('the export reads the same rows in the same order, chunk after chunk', async () => {
    if (!dbAvailable) return;
    for (const [sort, dir] of [['amount', 'asc'], ['status', 'desc']] as const) {
      const q = L({ atFrom: [day(120)] }, { q: tag, sort, dir });
      const listed = (await service.transactions(q)).items;
      const exp = await service.transactionsExport(q);
      expect(exp.total).toBe(listed.length);
      const rows = [...(await exp.fetchChunk(0, 2)), ...(await exp.fetchChunk(2, 2)), ...(await exp.fetchChunk(4, 2))];
      expect(rows.map((r) => r[4])).toEqual(listed.map((t) => t.amountCents / 100));
      expect(rows.map((r) => (r[0] as Date).toISOString())).toEqual(listed.map((t) => t.at));
    }
  });
});
