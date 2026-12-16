/**
 * MR-6 × F-14 (owner, 2026-12-15) against a REAL Postgres (:5436; :5433 is another project's, never written to): money
 * owed to an erased account that cannot be paid out stays owed for ERASED_BALANCE_HOLD_MONTHS after the erasure, then
 * goes to the platform. One transaction per account writes the pair (an adjustment that zeroes the tombstone's balance,
 * the platform's FinanceAudit entry under an idempotency key) and its action-log row; earnings, split versions and
 * payouts are never touched; the reconciliation does not flag it. Skips when the database is unreachable.
 *
 * Tombstones (all erased, a profile page, split v1 = 100 % theirs, no payout account):
 *   OLD    erased 13 months ago, 900 + 300 cents unpaid      → moved (1200)
 *   RECENT erased 2 months ago, 500 unpaid                    → kept (still in the hold)
 *   FROZEN erased 13 months ago, 700 unpaid, payouts frozen   → kept (an admin holds it)
 *   DEBT   erased 13 months ago, −200 (an adjustment)         → kept (nothing owed)
 *   PENDING erased 13 months ago, 800 available + 250 « en attente » → 800 now, the 250 once available
 */
import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { ANONYMIZED_DISPLAY_NAME, ERASED_BALANCE_FORFEIT, ERASED_BALANCE_FORFEIT_LABEL, ERASED_BALANCE_HOLD_MONTHS } from '@encre-et-plume/shared';
import { forfeitErasedBalances } from './erased-balance';
import { unpaidShares } from './payouts';
import { reconcile } from './reconciliation';
import { AdminFinanceService } from './admin-finance.service';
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
const monthsAgo = (m: number) => new Date(Date.now() - m * 31 * DAY);
const sum = (rows: { cents: number }[]) => rows.reduce((s, r) => s + r.cents, 0);
const run = (accounts: string[]) => forfeitErasedBalances(prisma, new Date(), accounts);
const noop = {} as never;
const finance = () => new AdminFinanceService(prisma as never, noop, noop, noop, noop, noop, noop, { get: async () => null } as never, noop);

async function tombstone(name: string, erasedMonthsAgo: number, earnings: number[]) {
  const a = await prisma.account.create({
    data: { displayName: ANONYMIZED_DISPLAY_NAME, email: `forfeit-${name}-${tag}@deleted.encre-et-plume.invalid`, passwordHash: 'x', profileSlug: `forfeit-${name}-${tag}`, deletedAt: monthsAgo(erasedMonthsAgo) },
  });
  const split = await prisma.revenueSplit.create({ data: { scope: 'profile', scopeId: a.id, version: 1, shares: [{ accountId: a.id, pct: 100 }], createdAt: monthsAgo(20) } });
  for (const [i, cents] of earnings.entries()) {
    await prisma.earning.create({ data: { kind: 'donation', scope: 'profile', scopeId: a.id, amountCents: cents, earnedAt: monthsAgo(14), providerRef: `pi_forfeit_${name}_${i}_${tag}`, splitId: split.id } });
  }
  ids[name] = a.id;
  return a.id;
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1 FROM "FinanceAudit" LIMIT 1`;
    dbAvailable = true;
  } catch {
    console.warn('erased-balance.integration: database unreachable (or not migrated), skipping');
    return;
  }
  const admin = await prisma.account.create({ data: { displayName: `Forfeit admin ${tag}`, email: `forfeit-admin-${tag}@example.test`, passwordHash: 'x', profileSlug: `forfeit-admin-${tag}`, role: 'admin' } });
  ids.ADMIN = admin.id;
  await tombstone('OLD', 13, [900, 300]);
  // A payout it was paid before its erasure (its earnings since are the unpaid ones).
  await prisma.payout.create({ data: { creatorId: ids.OLD, periodStart: monthsAgo(15), periodEnd: monthsAgo(15), grossCents: 2000, commissionCents: 160, vatCents: 32, netCents: 1808, status: 'paid', requestedAt: monthsAgo(15), paidAt: monthsAgo(15) } });
  await tombstone('RECENT', 2, [500]);
  await tombstone('FROZEN', 13, [700]);
  await prisma.payoutFreeze.create({ data: { accountId: ids.FROZEN, reason: 'Fraude présumée sur les dons de mars', frozenById: admin.id } });
  await tombstone('DEBT', 13, []);
  await prisma.balanceAdjustment.create({ data: { creatorId: ids.DEBT, amountCents: -200, reason: 'Trop-perçu', adminId: admin.id } });
  await tombstone('RACE', 13, [400]);
  // « En attente »: a share earned 2 days ago (here dated so; a late reversal can be) waits its 7 days like a payout would.
  await tombstone('PENDING', 13, [800]);
  const split = await prisma.revenueSplit.findFirstOrThrow({ where: { scopeId: ids.PENDING } });
  await prisma.earning.create({ data: { kind: 'donation', scope: 'profile', scopeId: ids.PENDING, amountCents: 250, earnedAt: new Date(Date.now() - 2 * DAY), providerRef: `pi_forfeit_PENDING_new_${tag}`, splitId: split.id } });
  await tombstone('TAKEN', 13, [600]);
});

afterAll(async () => {
  if (dbAvailable && ids.OLD) {
    const people = Object.values(ids);
    await prisma.userActionLog.deleteMany({ where: { targetId: { in: people } } });
    await prisma.financeAudit.deleteMany({ where: { targetId: { in: people } } });
    await prisma.balanceAdjustment.deleteMany({ where: { creatorId: { in: people } } });
    await prisma.payoutFreeze.deleteMany({ where: { accountId: { in: people } } });
    await prisma.payout.deleteMany({ where: { creatorId: { in: people } } });
    await prisma.earning.deleteMany({ where: { scopeId: { in: people } } });
    await prisma.revenueSplit.deleteMany({ where: { scopeId: { in: people } } });
    await prisma.account.deleteMany({ where: { id: { in: people } } });
  }
  await prisma.$disconnect();
});

describe('MR-6 × F-14: an erased account\'s unpaid balance goes to the platform after the hold', () => {
  it(`moves only a positive balance of a tombstone erased over ${ERASED_BALANCE_HOLD_MONTHS} months ago and not frozen, as one record pair + its log`, async () => {
    if (!dbAvailable) return;
    const before = {
      earnings: await prisma.earning.findMany({ where: { scopeId: ids.OLD }, orderBy: { id: 'asc' } }),
      splits: await prisma.revenueSplit.findMany({ where: { scopeId: ids.OLD } }),
      payouts: await prisma.payout.count({ where: { creatorId: ids.OLD } }),
    };
    expect(await run([ids.OLD, ids.RECENT, ids.FROZEN, ids.DEBT])).toBe(1);

    expect(await prisma.balanceAdjustment.findMany({ where: { creatorId: ids.OLD } })).toEqual([
      expect.objectContaining({ amountCents: -1200, reason: ERASED_BALANCE_FORFEIT, adminId: null }),
    ]);
    expect(await prisma.financeAudit.findMany({ where: { targetId: ids.OLD } })).toEqual([
      expect.objectContaining({ actorId: null, action: ERASED_BALANCE_FORFEIT, targetType: 'account', amountCents: 1200, reason: ERASED_BALANCE_FORFEIT, idempotencyKey: `${ERASED_BALANCE_FORFEIT}:${ids.OLD}:0` }),
    ]);
    expect(await prisma.userActionLog.findMany({ where: { targetId: ids.OLD } })).toEqual([
      expect.objectContaining({ actorId: null, action: 'balance_adjusted', targetType: 'account', metadata: { amountCents: -1200, reason: ERASED_BALANCE_FORFEIT } }),
    ]);
    expect(sum(await unpaidShares(prisma, ids.OLD))).toBe(0);
    // Never an edit of the past: earnings, split versions and payouts are as they were.
    expect(await prisma.earning.findMany({ where: { scopeId: ids.OLD }, orderBy: { id: 'asc' } })).toEqual(before.earnings);
    expect(await prisma.revenueSplit.findMany({ where: { scopeId: ids.OLD } })).toEqual(before.splits);
    expect(await prisma.payout.count({ where: { creatorId: ids.OLD } })).toBe(before.payouts);

    for (const kept of [ids.RECENT, ids.FROZEN, ids.DEBT]) {
      expect(await prisma.financeAudit.count({ where: { targetId: kept } })).toBe(0);
    }
    expect(await prisma.balanceAdjustment.count({ where: { creatorId: { in: [ids.RECENT, ids.FROZEN] } } })).toBe(0);
  });

  it('is idempotent: a second run moves nothing; money that comes back later is moved by a later run under the next key', async () => {
    if (!dbAvailable) return;
    expect(await run([ids.OLD])).toBe(0);
    expect(await prisma.balanceAdjustment.count({ where: { creatorId: ids.OLD } })).toBe(1);
    // A dispute won after the move hands 50 back to the tombstone (here, as a manual correction): moved on the next run.
    await prisma.balanceAdjustment.create({ data: { creatorId: ids.OLD, amountCents: 50, reason: 'Litige gagné', adminId: ids.ADMIN } });
    expect(await run([ids.OLD])).toBe(1);
    expect((await prisma.financeAudit.findMany({ where: { targetId: ids.OLD }, orderBy: { createdAt: 'asc' } })).map((a) => [a.idempotencyKey, a.amountCents])).toEqual([
      [`${ERASED_BALANCE_FORFEIT}:${ids.OLD}:0`, 1200],
      [`${ERASED_BALANCE_FORFEIT}:${ids.OLD}:1`, 50],
    ]);
    expect(sum(await unpaidShares(prisma, ids.OLD))).toBe(0);
  });

  it('moves only AVAILABLE money (the payout rule): a share « en attente » moves on a later run, once available', async () => {
    if (!dbAvailable) return;
    expect(await run([ids.PENDING])).toBe(1);
    expect(await prisma.financeAudit.findMany({ where: { targetId: ids.PENDING }, select: { amountCents: true } })).toEqual([{ amountCents: 800 }]);
    expect(sum(await unpaidShares(prisma, ids.PENDING))).toBe(250); // still owed, still waiting
    expect(await run([ids.PENDING])).toBe(0);
    expect(await forfeitErasedBalances(prisma, new Date(Date.now() + 8 * DAY), [ids.PENDING])).toBe(1);
    expect((await prisma.financeAudit.findMany({ where: { targetId: ids.PENDING }, orderBy: { createdAt: 'asc' } })).map((a) => [a.idempotencyKey, a.amountCents])).toEqual([
      [`${ERASED_BALANCE_FORFEIT}:${ids.PENDING}:0`, 800],
      [`${ERASED_BALANCE_FORFEIT}:${ids.PENDING}:1`, 250],
    ]);
    expect(sum(await unpaidShares(prisma, ids.PENDING))).toBe(0);
  });

  it('two runs racing move it once (the payee row lock); a key already taken rolls the whole pair back', async () => {
    if (!dbAvailable) return;
    const [a, b] = await Promise.all([run([ids.RACE]), run([ids.RACE])]);
    expect(a + b).toBe(1);
    expect(await prisma.balanceAdjustment.count({ where: { creatorId: ids.RACE } })).toBe(1);
    // Another writer already holds the key: the transaction fails on it and writes nothing (never half a pair).
    await prisma.financeAudit.create({ data: { actorId: null, action: ERASED_BALANCE_FORFEIT, targetType: 'account', targetId: ids.TAKEN, amountCents: 600, reason: ERASED_BALANCE_FORFEIT, idempotencyKey: `${ERASED_BALANCE_FORFEIT}:${ids.TAKEN}:0` } });
    expect(await run([ids.TAKEN])).toBe(0);
    expect(await prisma.balanceAdjustment.count({ where: { creatorId: ids.TAKEN } })).toBe(0);
    expect(await prisma.userActionLog.count({ where: { targetId: ids.TAKEN } })).toBe(0);
  });

  it('shows in the AD-12 « Ajustements » view as the platform\'s move, with its motif in French', async () => {
    if (!dbAvailable) return;
    const { items } = await finance().adjustments(L(ADJUSTMENTS_SPEC, { creatorId: [ids.OLD] }));
    expect(items).toEqual(
      expect.arrayContaining([expect.objectContaining({ amountCents: -1200, reason: ERASED_BALANCE_FORFEIT_LABEL, admin: 'Encre & Plume', creator: { id: ids.OLD, displayName: ANONYMIZED_DISPLAY_NAME, deleted: true } })]),
    );
    expect(ERASED_BALANCE_FORFEIT_LABEL).not.toMatch(/—|·/);
  });

  it('every AD-12 row that names an erased account says so (shown as plain text: it has no financial summary)', async () => {
    if (!dbAvailable) return;
    const freezes = await finance().freezes(L(FREEZES_SPEC));
    expect(freezes.items.find((f) => f.creator.id === ids.FROZEN)?.creator).toEqual({ id: ids.FROZEN, displayName: ANONYMIZED_DISPLAY_NAME, deleted: true });
    const payouts = await finance().transactions(L(TX_SPEC, { type: ['payout'], userId: [ids.OLD], atFrom: [monthsAgo(16).toISOString().slice(0, 10)] }));
    expect(payouts.items.map((t) => t.to)).toEqual([expect.objectContaining({ kind: 'account', id: ids.OLD, deleted: true })]);
    // A live account carries no flag.
    await prisma.balanceAdjustment.create({ data: { creatorId: ids.ADMIN, amountCents: 100, reason: 'Écart de rapprochement', adminId: ids.ADMIN } });
    expect((await finance().adjustments(L(ADJUSTMENTS_SPEC, { creatorId: [ids.ADMIN] }))).items[0].creator).toEqual({ id: ids.ADMIN, displayName: `Forfeit admin ${tag}` });
  });

  it('the reserved motif is the platform\'s alone: an admin adjustment with it is refused, nothing written', async () => {
    if (!dbAvailable) return;
    const live = await prisma.account.create({ data: { displayName: `Forfeit live ${tag}`, email: `forfeit-live-${tag}@example.test`, passwordHash: 'x', profileSlug: `forfeit-live-${tag}` } });
    ids.LIVE = live.id;
    for (const reason of [ERASED_BALANCE_FORFEIT, ` ${ERASED_BALANCE_FORFEIT.toUpperCase()} `]) {
      await expect(finance().adjust(ids.ADMIN, live.id, { amountCents: 100, reason, idempotencyKey: randomUUID() })).rejects.toThrow(BadRequestException);
    }
    expect(await prisma.balanceAdjustment.count({ where: { creatorId: live.id } })).toBe(0);
  });

  it('the reconciliation does not flag it: no provider movement, no ledger row it compares', async () => {
    if (!dbAvailable) return;
    const yesterday = new Date(Date.now() - DAY);
    const charges = (await prisma.earning.findMany({ where: { scopeId: ids.OLD } })).map((e) => ({ ref: e.providerRef!, amountCents: e.amountCents, at: yesterday }));
    const provider = { moneyBetween: jest.fn().mockResolvedValue({ charges, transfers: [], refunds: [], disputes: [] }), subscriptionTierTag: jest.fn().mockResolvedValue(null) };
    const redis = { set: jest.fn().mockResolvedValue(undefined) };
    const drift = await reconcile(prisma, provider, undefined, new Date(), { redis });
    expect(drift).toMatchObject({ earning_missing: 0, earning_amount: 0, payout_missing: 0, payout_amount: 0, refund_missing: 0, refund_amount: 0, dispute_missing: 0 });
    const report = JSON.stringify(redis.set.mock.calls[0][1]);
    for (const id of [ids.OLD, ...charges.map((c) => c.ref)]) expect(report).not.toContain(id);
  });
});
