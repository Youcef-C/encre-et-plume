/**
 * MR-5 « Revenus » against a REAL Postgres: the SQL is the logic (each earning read under the split version
 * recorded on it, windows, totals, keyset paging). The E&P database is on :5436; :5433 is another
 * project's Postgres, never written to from here. Skips when the database is unreachable.
 *
 * The group: A (owner) and B co-authored « W » 50 / 50 (version 1); B was removed, M joined, the split is
 * now A 70 / M 30 (version 2). B keeps what was earned under version 1, never more; M never gets any of it.
 */
import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { RevenueService } from './revenue.service';
import { SubscribersService } from './subscribers.service';

// The E&P database is on :5436; :5433 is another project's Postgres, never written to from here.
process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const ids: Record<string, string> = {};
const blocks = { hiddenAuthorIds: jest.fn().mockResolvedValue(new Set<string>()) };
const service = () => new RevenueService(prisma as never, new SubscribersService(prisma as never, blocks as never), blocks as never);

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const monthStart = (back = 0) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
};
const ym = (d: Date) => d.toISOString().slice(0, 7);

/** The fixture's earnings on W: amount, when, and the version recorded on each (1: A 50 / B 50, 2: A 70 / M 30). */
const W_EARNINGS = [
  { key: 'e1', kind: 'subscription', amount: 1200, days: 15, v: 1, sub: 'subF1', tier: 'mecene', reason: 'first' },
  { key: 'e2', kind: 'donation', amount: 2000, days: 12, v: 1 },
  { key: 'e3', kind: 'subscription', amount: 300, days: 5, v: 2, sub: 'subF2', tier: 'lecture', reason: 'renewal' },
  { key: 'e4', kind: 'subscription', amount: 450, days: 3, v: 2, sub: 'subF1', tier: 'mecene', reason: 'upgrade' },
] as const;
const PCT: Record<number, Record<string, number>> = { 1: { A: 50, B: 50 }, 2: { A: 70, M: 30 } };
/** What a member's share of W should be, from the fixture (the oracle, in plain code). */
const shareOf = (who: string, since: Date, kind?: string) =>
  W_EARNINGS.filter((e) => ago(e.days) >= since && (!kind || e.kind === kind)).reduce((sum, e) => sum + (e.amount * (PCT[e.v][who] ?? 0)) / 100, 0);

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    console.warn('revenue.integration: database unreachable, skipping');
    return;
  }
  const account = (name: string, deletedAt: Date | null = null) =>
    prisma.account.create({ data: { displayName: `MR5 ${name}`, email: `mr5-${name}-${tag}@example.test`, passwordHash: 'x', profileSlug: `mr5-${name}-${tag}`, deletedAt } });
  const [a, b, m, f1, f2, s, c] = await Promise.all([
    account('a'), account('b'), account('m'), account('f1'), account('f2', new Date()), account('s'), account('c'),
  ]);
  Object.assign(ids, { A: a.id, B: b.id, M: m.id, F1: f1.id, F2: f2.id, S: s.id, C: c.id });

  const w = await prisma.work.create({ data: { slug: `mr5-w-${tag}`, title: 'Lames de Brume MR5', genre: 'Seinen', publishedAt: new Date() } });
  const w2 = await prisma.work.create({ data: { slug: `mr5-w2-${tag}`, title: "Carnet d'encre MR5", genre: 'Seinen', publishedAt: new Date() } });
  const p = await prisma.project.create({ data: { ownerId: a.id, title: 'W', slug: `mr5-w-${tag}`, workId: w.id } });
  const p2 = await prisma.project.create({ data: { ownerId: a.id, title: 'W2', slug: `mr5-w2-${tag}`, workId: w2.id } });
  Object.assign(ids, { W: w.id, W2: w2.id, P: p.id, P2: p2.id });
  await prisma.workCreator.createMany({
    data: [
      { workId: w.id, accountId: a.id, role: 'scenariste', groupRole: 'leader', sharePct: 70 },
      { workId: w.id, accountId: b.id, role: 'dessinateur', order: 1, sharePct: 0, retiredAt: ago(10) },
      { workId: w.id, accountId: m.id, role: 'dessinateur', order: 2, sharePct: 30 },
      { workId: w2.id, accountId: a.id, role: 'dessinateur', groupRole: 'leader', sharePct: 100 },
    ],
  });
  const v1 = await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: w.id, version: 1, shares: [{ accountId: a.id, pct: 50 }, { accountId: b.id, pct: 50 }], createdAt: ago(30) } });
  const v2 = await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: w.id, version: 2, shares: [{ accountId: a.id, pct: 70 }, { accountId: m.id, pct: 30 }], createdAt: ago(10) } });
  await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: w2.id, version: 1, shares: [{ accountId: a.id, pct: 100 }] } });
  const lecture = await prisma.supportTier.create({ data: { scope: 'project', scopeId: w.id, name: 'Lecture', priceCents: 300, order: 0 } });
  const mecene = await prisma.supportTier.create({ data: { scope: 'project', scopeId: w.id, name: 'Mécène', priceCents: 1200, order: 1 } });
  const subF1 = await prisma.subscription.create({
    data: { supporterId: f1.id, scope: 'project', scopeId: w.id, tierId: mecene.id, status: 'active', startedAt: ago(15), currentPeriodEnd: new Date(Date.now() + 15 * DAY) },
  });
  const subF2 = await prisma.subscription.create({
    data: { supporterId: f2.id, scope: 'project', scopeId: w.id, tierId: lecture.id, status: 'cancelled', startedAt: ago(40), cancelledAt: ago(2), currentPeriodEnd: new Date(Date.now() + 5 * DAY) },
  });
  const donation = await prisma.donation.create({ data: { donorId: f2.id, scope: 'project', scopeId: w.id, amountCents: 2000, status: 'paid', paidAt: ago(12) } });
  Object.assign(ids, { v1: v1.id, v2: v2.id, lecture: lecture.id, mecene: mecene.id, subF1: subF1.id, subF2: subF2.id, donation: donation.id });
  const refs: Record<string, string> = { subF1: subF1.id, subF2: subF2.id, lecture: lecture.id, mecene: mecene.id };
  for (const e of W_EARNINGS) {
    const row = await prisma.earning.create({
      data: {
        kind: e.kind,
        scope: 'project',
        scopeId: w.id,
        amountCents: e.amount,
        earnedAt: ago(e.days),
        providerRef: `mr5_${e.key}_${tag}`,
        splitId: e.v === 1 ? v1.id : v2.id,
        ...(e.kind === 'donation' ? { donationId: donation.id } : { subscriptionId: refs[e.sub], tierId: refs[e.tier], reason: e.reason }),
      },
    });
    ids[e.key] = row.id;
  }

  // C: a page of support alone, for the monthly series: this month, last month, and the same month a year earlier.
  const vc = await prisma.revenueSplit.create({ data: { scope: 'profile', scopeId: c.id, version: 1, shares: [{ accountId: c.id, pct: 100 }] } });
  const minute = 60_000;
  await prisma.earning.createMany({
    data: [
      { at: new Date(monthStart(0).getTime() + minute), amount: 700, ref: 'c0' },
      { at: new Date(monthStart(1).getTime() + minute), amount: 1000, ref: 'c1' },
      { at: new Date(monthStart(13).getTime() + minute), amount: 400, ref: 'c13' },
    ].map((x) => ({ kind: 'donation', scope: 'profile', scopeId: c.id, amountCents: x.amount, earnedAt: x.at, providerRef: `mr5_${x.ref}_${tag}`, splitId: vc.id })),
  });
  ids['vc'] = vc.id;

  // D: two live projects at 50 % each (333 earned on each: 166,5 cents of D's, a half-cent apiece), one whose
  // project was deleted (CS-16 grace) and one purged (the work stays, its project row is gone).
  const d = await account('d');
  ids.D = d.id;
  const work = (k: string, title: string) => prisma.work.create({ data: { slug: `mr5-${k}-${tag}`, title, genre: 'Seinen', publishedAt: new Date() } });
  const [wd1, wd2, wd3, wd4] = await Promise.all([work('wd1', 'Brumes MR5'), work('wd2', 'Cendres MR5'), work('wd3', 'Marées MR5'), work('wd4', 'Ressacs MR5')]);
  Object.assign(ids, { WD1: wd1.id, WD2: wd2.id, WD3: wd3.id, WD4: wd4.id });
  const projs = await Promise.all(
    [wd1, wd2, wd3].map((x, i) => prisma.project.create({ data: { ownerId: d.id, title: x.title, slug: x.slug, workId: x.id, ...(i === 2 && { deletedAt: ago(1) }) } })),
  );
  ids.PD = projs.map((x) => x.id).join(',');
  await prisma.workCreator.createMany({ data: [wd1, wd2, wd3, wd4].map((x) => ({ workId: x.id, accountId: d.id, role: 'scenariste', groupRole: 'leader', sharePct: 100 })) });
  const split = (x: { id: string }, shares: object[]) => prisma.revenueSplit.create({ data: { scope: 'project', scopeId: x.id, version: 1, shares: shares as never } });
  const half = [{ accountId: d.id, pct: 50 }, { accountId: a.id, pct: 50 }];
  const [s1, s2, s3, s4] = await Promise.all([split(wd1, half), split(wd2, half), split(wd3, [{ accountId: d.id, pct: 100 }]), split(wd4, [{ accountId: d.id, pct: 100 }])]);
  const dTier = await prisma.supportTier.create({ data: { scope: 'project', scopeId: wd1.id, name: 'Lecture', priceCents: 300 } });
  const d3Tier = await prisma.supportTier.create({ data: { scope: 'project', scopeId: wd3.id, name: 'Lecture', priceCents: 300 } });
  // Activity: a cancellation 10 days ago (shown), one 100 days ago (past the 90-day feed), one on the deleted project.
  const dSub = (scopeId: string, tierId: string, cancelledDays: number, supporter: string) =>
    prisma.subscription.create({ data: { supporterId: supporter, scope: 'project', scopeId, tierId, status: 'cancelled', startedAt: ago(200), cancelledAt: ago(cancelledDays), currentPeriodEnd: ago(cancelledDays - 20) } });
  const [, , oldSub] = await Promise.all([dSub(wd1.id, dTier.id, 10, f1.id), dSub(wd3.id, d3Tier.id, 3, f1.id), dSub(wd1.id, dTier.id, 100, s.id)]);
  await prisma.earning.createMany({
    data: [
      { scopeId: wd1.id, amount: 333, splitId: s1.id, days: 4 },
      { scopeId: wd2.id, amount: 333, splitId: s2.id, days: 4 },
      { scopeId: wd3.id, amount: 5000, splitId: s3.id, days: 4 },
      { scopeId: wd4.id, amount: 1000, splitId: s4.id, days: 4 },
    ].map((x, i) => ({ kind: 'subscription', reason: 'renewal', scope: 'project', scopeId: x.scopeId, amountCents: x.amount, earnedAt: ago(x.days), providerRef: `mr5_d${i}_${tag}`, splitId: x.splitId })),
  });
  // A first charge 100 days ago on WD1: past the 90-day feed too.
  await prisma.earning.create({ data: { kind: 'subscription', scope: 'project', scopeId: wd1.id, amountCents: 300, earnedAt: ago(100), providerRef: `mr5_dold_${tag}`, splitId: s1.id, subscriptionId: oldSub.id, tierId: dTier.id, reason: 'first' } });
});

afterAll(async () => {
  if (dbAvailable && ids.W) {
    const works = ['W', 'W2', 'WD1', 'WD2', 'WD3', 'WD4'].map((k) => ids[k]).filter(Boolean);
    await prisma.earning.deleteMany({ where: { scopeId: { in: [...works, ids.C] } } });
    await prisma.donation.deleteMany({ where: { id: ids.donation } });
    await prisma.subscription.deleteMany({ where: { scopeId: { in: works } } });
    await prisma.supportTier.deleteMany({ where: { scopeId: { in: works } } });
    await prisma.revenueSplit.deleteMany({ where: { scopeId: { in: [...works, ids.C] } } });
    await prisma.workCreator.deleteMany({ where: { workId: { in: works } } });
    await prisma.project.deleteMany({ where: { id: { in: [ids.P, ids.P2, ...(ids.PD ?? '').split(',').filter(Boolean)] } } });
    await prisma.work.deleteMany({ where: { id: { in: works } } });
    await prisma.account.deleteMany({ where: { id: { in: ['A', 'B', 'M', 'F1', 'F2', 'S', 'C', 'D'].map((k) => ids[k]).filter(Boolean) } } });
  }
  await prisma.$disconnect();
});

describe('MR-5 « Revenus » read-side (real Postgres)', () => {
  it('overview: each member sees ITS share under the version recorded on each earning; the shares reconcile with the gross', async () => {
    if (!dbAvailable) return;
    const window = ago(30);
    const [a, b, m] = await Promise.all([service().overview(ids.A), service().overview(ids.B), service().overview(ids.M)]);
    expect(a.myMonthlyCents).toBe(shareOf('A', window)); // 1 600 under v1 + 525 under v2
    expect(b.myMonthlyCents).toBe(shareOf('B', window)); // removed: 1 600, earned under v1 while a member
    expect(m.myMonthlyCents).toBe(shareOf('M', window)); // joined later: 225, nothing of v1
    expect(a.myMonthlyCents + b.myMonthlyCents + m.myMonthlyCents).toBe(3950); // sum of co-author shares = 100 %
    expect(a.grossCents).toBe(3950);
    expect(b.grossCents).toBe(0); // the project's figures are no longer B's
    expect(a.projectCount).toBe(2);
    expect(b.projectCount).toBe(0);
  });

  it('overview: « ce mois-ci » by kind, subscribers (renewing) and the net change over the window, the next payout date', async () => {
    if (!dbAvailable) return;
    const a = await service().overview(ids.A);
    expect(a.thisMonth).toEqual({
      subscriptionsCents: Math.round(shareOf('A', monthStart(), 'subscription')),
      donationsCents: Math.round(shareOf('A', monthStart(), 'donation')),
      totalCents: Math.round(shareOf('A', monthStart(), 'subscription')) + Math.round(shareOf('A', monthStart(), 'donation')),
    });
    expect(a.subscribers).toEqual({ count: 1, delta: 0 }); // F1 renews; F2 cancelled (+1 started, -1 cancelled in 30 days)
    expect(a.nextPayoutDate).toBe(new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toISOString());
  });

  it('overview of someone with no project and no page revenue: zeros, never another person\'s figures', async () => {
    if (!dbAvailable) return;
    expect(await service().overview(ids.S)).toMatchObject({ myMonthlyCents: 0, grossCents: 0, projectCount: 0, subscribers: { count: 0, delta: 0 }, thisMonth: { totalCents: 0 } });
  });

  it('projects: my rows with role, subscribers, gross, my effective share and my part; a project without revenue shows the share I hold', async () => {
    if (!dbAvailable) return;
    const res = await service().projects(ids.A, {});
    const w = res.items.find((r) => r.scopeId === ids.W)!;
    expect(w).toEqual({
      scope: 'project', scopeId: ids.W, title: 'Lames de Brume MR5', slug: `mr5-w-${tag}`, role: 'scenariste', state: 'current',
      subscriberCount: 1, grossMonthlyCents: 3950, myMonthlyCents: 2125, mySharePct: 53.8,
    });
    const w2 = res.items.find((r) => r.scopeId === ids.W2)!;
    expect(w2).toMatchObject({ grossMonthlyCents: 0, myMonthlyCents: 0, mySharePct: 100, subscriberCount: 0 });
    expect(res.items).toHaveLength(2); // no page row: nothing earned nor subscribed on A's page
    expect(res.totals).toEqual({ subscriberCount: 1, grossMonthlyCents: 3950, myMonthlyCents: 2125 });
    expect(res.nextCursor).toBeNull();
  });

  it('projects: a removed co-author keeps a row with ONLY what it earned while a member (never the project\'s current figures)', async () => {
    if (!dbAvailable) return;
    const res = await service().projects(ids.B, {});
    expect(res.items).toEqual([
      { scope: 'project', scopeId: ids.W, title: 'Lames de Brume MR5', slug: `mr5-w-${tag}`, role: 'dessinateur', state: 'left', subscriberCount: null, grossMonthlyCents: null, mySharePct: null, myMonthlyCents: 1600 },
    ]);
    expect(res.totals).toEqual({ subscriberCount: 0, grossMonthlyCents: 0, myMonthlyCents: 1600 });
    expect((await service().projects(ids.S, {})).items).toEqual([]);
  });

  it('projects: paginated (the totals stay those of every row)', async () => {
    if (!dbAvailable) return;
    const first = await service().projects(ids.A, {}, 1);
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = await service().projects(ids.A, { cursor: first.nextCursor! }, 1);
    expect(second.items).toHaveLength(1);
    expect(second.items[0].scopeId).not.toBe(first.items[0].scopeId);
    expect(second.totals).toEqual(first.totals);
  });

  it('trend: one entry per month (the running one last), and the last complete month against the same month a year earlier', async () => {
    if (!dbAvailable) return;
    const t = await service().trend(ids.C, 8);
    expect(t.months).toHaveLength(8);
    expect(t.months[7]).toEqual({ month: ym(monthStart(0)), myCents: 700 });
    expect(t.months[6]).toEqual({ month: ym(monthStart(1)), myCents: 1000 });
    expect(t.months[0].month).toBe(ym(monthStart(7)));
    expect(t.yearOverYearPct).toBe(150); // 1 000 against 400
    const b = await service().trend(ids.B, 8);
    expect(b.months.reduce((s, x) => s + x.myCents, 0)).toBe(1600); // B's v1 share, wherever the months fall
    expect((await service().trend(ids.S, 8)).yearOverYearPct).toBeNull();
  });

  it('by tier: the project that earned most, subscribers per tier and what each tier\'s charges earned (the tier recorded on each)', async () => {
    if (!dbAvailable) return;
    const t = await service().byTier(ids.A);
    expect(t).toMatchObject({ scope: 'project', scopeId: ids.W, title: 'Lames de Brume MR5', total: 2 });
    expect(t.tiers).toEqual([
      { id: ids.lecture, name: 'Lecture', priceCents: 300, subscriberCount: 1, revenueCents: 300 },
      { id: ids.mecene, name: 'Mécène', priceCents: 1200, subscriberCount: 1, revenueCents: 1650 },
    ]);
    // A current member who is not the owner sees it too; a removed one never (its page instead), nor a stranger.
    await expect(service().byTier(ids.M)).resolves.toMatchObject({ scopeId: ids.W });
    await expect(service().byTier(ids.B)).resolves.toMatchObject({ scope: 'profile', scopeId: ids.B, total: 0, tiers: [] });
    await expect(service().byTier(ids.S)).resolves.toMatchObject({ scope: 'profile', scopeId: ids.S, total: 0, tiers: [] });
  });

  it('activity: new subscription, upgrade, donation, cancellation, newest first; names for the owner only, never a deleted account', async () => {
    if (!dbAvailable) return;
    const a = await service().activity(ids.A, {});
    expect(a.items.map((x) => [x.type, x.amountCents, x.tierName])).toEqual([
      ['cancellation', 300, 'Lecture'],
      ['tier_upgrade', 450, 'Mécène'],
      ['donation', 2000, null],
      ['new_sub', 1200, 'Mécène'],
    ]);
    expect(a.items.map((x) => x.actor?.displayName ?? null)).toEqual([null, 'MR5 f1', null, 'MR5 f1']); // F2 deleted its account
    expect(a.items[0]).toMatchObject({ scope: 'project', scopeId: ids.W, scopeTitle: 'Lames de Brume MR5' });
    // M (a current member, not the owner) sees the events without the supporters' identities; B (removed) sees none.
    const m = await service().activity(ids.M, {});
    expect(m.items).toHaveLength(4);
    expect(m.items.every((x) => x.actor === null)).toBe(true);
    expect((await service().activity(ids.B, {})).items).toEqual([]);
  });

  it('activity: keyset paging on (time, id)', async () => {
    if (!dbAvailable) return;
    const first = await service().activity(ids.A, {}, 3);
    expect(first.items).toHaveLength(3);
    expect(first.nextCursor).not.toBeNull();
    const rest = await service().activity(ids.A, { cursor: first.nextCursor! }, 3);
    expect(rest.items.map((x) => x.type)).toEqual(['new_sub']);
    expect(rest.nextCursor).toBeNull();
  });

  it('a deleted or purged project is not current: my share stays mine, as a row with my part only; its figures go', async () => {
    if (!dbAvailable) return;
    const res = await service().projects(ids.D, {});
    expect(res.items.map((r) => [r.scopeId, r.state])).toEqual([
      [ids.WD1, 'current'],
      [ids.WD2, 'current'],
      [ids.WD3, 'deleted'], // soft-deleted (CS-16 grace)
      [ids.WD4, 'deleted'], // purged: the work and the credit stay, the project is gone
    ]);
    expect(res.items[2]).toMatchObject({ subscriberCount: null, grossMonthlyCents: null, mySharePct: null, myMonthlyCents: 5000 });
    const o = await service().overview(ids.D);
    expect(o).toMatchObject({ projectCount: 2, grossCents: 666 });
    // Never broken down nor followed, even when it earned the most.
    expect((await service().byTier(ids.D)).scopeId).not.toBe(ids.WD3);
    expect((await service().activity(ids.D, {})).items.some((x) => x.scopeId === ids.WD3)).toBe(false);
  });

  it('each row\'s « = /mois » is rounded once and the Total and « Ma part mensuelle » are the sum of those very cents', async () => {
    if (!dbAvailable) return;
    const res = await service().projects(ids.D, {});
    expect(res.items.map((r) => r.myMonthlyCents)).toEqual([167, 167, 5000, 1000]); // 166,5 twice
    const sum = res.items.reduce((s, r) => s + r.myMonthlyCents, 0);
    expect(res.totals.myMonthlyCents).toBe(sum);
    expect((await service().overview(ids.D)).myMonthlyCents).toBe(sum);
  });

  it('activity covers the last 90 days only', async () => {
    if (!dbAvailable) return;
    const items = (await service().activity(ids.D, {})).items;
    expect(items.map((x) => x.type)).toEqual(['cancellation']); // the one 10 days ago; not the 100-day-old cancel nor first charge
  });

  it('a cursor that matches the format but is no date answers 400, never 500', async () => {
    if (!dbAvailable) return;
    await expect(service().activity(ids.A, { cursor: `2026-13-45T10:00:00.000Z~${ids.A}` })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('MR-7: a refund is « Activité récente » of its own (the amount given back), and every figure nets it', async () => {
    if (!dbAvailable) return;
    const before = await service().overview(ids.A);
    const original = await prisma.earning.findFirstOrThrow({ where: { scopeId: ids.W, kind: 'donation' } });
    await prisma.earning.create({
      data: {
        kind: 'donation', scope: 'project', scopeId: ids.W, amountCents: -500, earnedAt: new Date(), providerRef: `mr5_refund_${tag}`,
        donationId: original.donationId, splitId: original.splitId, reason: 'refund', reversesId: original.id,
      },
    });
    const a = await service().activity(ids.A, {});
    expect(a.items.map((x) => [x.type, x.amountCents])[0]).toEqual(['refund', 500]);
    expect(a.items.filter((x) => x.type === 'donation')).toHaveLength(1); // the refund is never a second gift
    expect((await service().overview(ids.A)).grossCents).toBe(before.grossCents - 500);
  });
});
