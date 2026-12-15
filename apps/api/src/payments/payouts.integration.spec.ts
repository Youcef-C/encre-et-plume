/**
 * MR-6 « Versements » against a REAL Postgres: the SQL is the logic (each earning's share under the split
 * version RECORDED on it, by largest remainder, paid once), and the partial unique index is the double
 * withdrawal guard. The E&P database is on :5436; :5433 is another project's Postgres, never written to.
 * Skips when the database is unreachable.
 *
 * The group: A and B co-author « W »; version 1 (A 50 / B 50) then version 2 (A 70 / B 30). The live split then
 * moves to A 100 (version 3): nothing already earned moves with it.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PAYOUT_MIN_CENTS, payoutBreakdown } from '@encre-et-plume/shared';
import { createPaymentProvider, PayoutRejectedError } from './payment-provider';
import { PayoutsService } from './payouts.service';
import { MONEY_REDRIVE_JOB, PAYOUT_JOB, runScheduledPayouts, unpaidShares } from './payouts';
import { PayoutsProcessor } from '../queue/processors/payouts.processor';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const ids: Record<string, string> = {};
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const IBAN = 'FR76 3000 6000 0112 3456 7890 189';

const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
const redis = { setNx: jest.fn().mockResolvedValue(true), delIfEquals: jest.fn().mockResolvedValue(undefined) };
const fake = createPaymentProvider({ WEB_ORIGIN: 'http://localhost:3000' });
const service = () => new PayoutsService(prisma as never, queue as never, fake, redis as never);
const worker = (provider = fake) => new PayoutsProcessor(prisma as never, queue as never, provider, redis as never);
const job = (name: string) => ({ name }) as never;

/** The fixture's earnings on W: amount, when, the version recorded on it. */
const W_EARNINGS = [
  { key: 'e1', amount: 1001, days: 15, v: 1 },
  { key: 'e2', amount: 2000, days: 12, v: 1 },
  { key: 'e3', amount: 455, days: 3, v: 2 },
] as const;
const PCT: Record<number, Record<string, number>> = { 1: { A: 50, B: 50 }, 2: { A: 70, B: 30 } };

/** The oracle in plain code: each earning split by largest remainder (ties to the smaller account id). */
function shareOf(who: 'A' | 'B'): number {
  return W_EARNINGS.reduce((sum, e) => {
    const parts = Object.entries(PCT[e.v]).map(([k, pct]) => ({ k, id: ids[k], base: Math.floor((e.amount * pct) / 100), rem: (e.amount * pct) % 100 }));
    let left = e.amount - parts.reduce((s, p) => s + p.base, 0);
    parts.sort((x, y) => y.rem - x.rem || (x.id < y.id ? -1 : 1));
    for (const p of parts) if (left-- > 0) p.base += 1;
    return sum + (parts.find((p) => p.k === who)?.base ?? 0);
  }, 0);
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1 FROM "Payout" LIMIT 1`;
    dbAvailable = true;
  } catch {
    console.warn('payouts.integration: database unreachable (or MR-6 not migrated), skipping');
    return;
  }
  const account = (name: string) =>
    prisma.account.create({ data: { displayName: `MR6 ${name}`, email: `mr6-${name}-${tag}@example.test`, passwordHash: 'x', profileSlug: `mr6-${name}-${tag}` } });
  const [a, b, c, d, e] = await Promise.all([account('a'), account('b'), account('c'), account('d'), account('e')]);
  Object.assign(ids, { A: a.id, B: b.id, C: c.id, D: d.id, E: e.id });

  const w = await prisma.work.create({ data: { slug: `mr6-w-${tag}`, title: 'Lames de Brume MR6', genre: 'Seinen', publishedAt: new Date() } });
  ids.W = w.id;
  await prisma.workCreator.createMany({
    data: [
      { workId: w.id, accountId: a.id, role: 'scenariste', groupRole: 'leader', sharePct: 70 },
      { workId: w.id, accountId: b.id, role: 'dessinateur', order: 1, sharePct: 30 },
      { workId: w.id, accountId: c.id, role: 'coloriste', order: 2, sharePct: 0 },
    ],
  });
  const v1 = await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: w.id, version: 1, shares: [{ accountId: a.id, pct: 50 }, { accountId: b.id, pct: 50 }], createdAt: ago(30) } });
  const v2 = await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: w.id, version: 2, shares: [{ accountId: a.id, pct: 70 }, { accountId: b.id, pct: 30 }], createdAt: ago(5) } });
  for (const x of W_EARNINGS) {
    const row = await prisma.earning.create({
      data: { kind: 'donation', scope: 'project', scopeId: w.id, amountCents: x.amount, earnedAt: ago(x.days), providerRef: `mr6_${x.key}_${tag}`, splitId: x.v === 1 ? v1.id : v2.id },
    });
    ids[x.key] = row.id;
  }
  // The live split moves AFTER all of that: A takes everything from now on.
  await prisma.workCreator.updateMany({ where: { workId: w.id, accountId: b.id }, data: { sharePct: 0 } });
  await prisma.workCreator.updateMany({ where: { workId: w.id, accountId: a.id }, data: { sharePct: 100 } });
  await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: w.id, version: 3, shares: [{ accountId: a.id, pct: 100 }] } });

  // D: a page under the minimum. E: a page that earned last month (before the run's cutoff) and today.
  const page = (who: string) => prisma.revenueSplit.create({ data: { scope: 'profile', scopeId: ids[who], version: 1, shares: [{ accountId: ids[who], pct: 100 }], createdAt: ago(60) } });
  const [vd, ve] = await Promise.all([page('D'), page('E')]);
  const pageEarning = (who: string, split: string, amount: number, at: Date, key: string) =>
    prisma.earning.create({ data: { kind: 'donation', scope: 'profile', scopeId: ids[who], amountCents: amount, earnedAt: at, providerRef: `mr6_${key}_${tag}`, splitId: split } });
  await pageEarning('D', vd.id, PAYOUT_MIN_CENTS - 1, ago(2), 'd1');
  await pageEarning('E', ve.id, 1500, ago(40), 'e_old');
  await pageEarning('E', ve.id, 700, new Date(), 'e_new');
  await prisma.payoutMethod.create({ data: { accountId: e.id, ibanLast4: '0189', providerRef: `acct_sim_e_${tag}`, verified: true } });
});

afterAll(async () => {
  if (dbAvailable && ids.A) {
    const accounts = [ids.A, ids.B, ids.C, ids.D, ids.E];
    await prisma.payout.deleteMany({ where: { creatorId: { in: accounts } } }); // items cascade
    await prisma.payoutMethod.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.earning.deleteMany({ where: { OR: [{ scopeId: ids.W }, { scopeId: { in: accounts } }] } });
    await prisma.paymentEvent.deleteMany({ where: { eventId: { startsWith: `evt_mr6_${tag}` } } });
    await prisma.revenueSplit.deleteMany({ where: { scopeId: { in: [ids.W, ...accounts] } } });
    await prisma.workCreator.deleteMany({ where: { workId: ids.W } });
    await prisma.work.deleteMany({ where: { id: ids.W } });
    await prisma.account.deleteMany({ where: { id: { in: accounts } } });
  }
  await prisma.$disconnect();
});

beforeEach(() => queue.enqueue.mockClear());

describe('MR-6 balance: each earning under the split version recorded on it, never the live one', () => {
  it('every earning\'s shares add back up to it exactly (largest remainder), and the balance is my part of each', async () => {
    if (!dbAvailable) return;
    const [a, b] = await Promise.all([unpaidShares(prisma as never, ids.A), unpaidShares(prisma as never, ids.B)]);
    for (const x of W_EARNINGS) {
      expect((a.find((r) => r.earningId === ids[x.key])?.cents ?? 0) + (b.find((r) => r.earningId === ids[x.key])?.cents ?? 0)).toBe(x.amount);
    }
    const balance = await service().balance(ids.A);
    expect(balance).toMatchObject({ availableCents: shareOf('A'), currency: 'eur', since: expect.any(String), blocked: 'no_method', minimumCents: PAYOUT_MIN_CENTS });
    expect(balance.breakdown).toEqual(payoutBreakdown(shareOf('A')));
    expect(new Date(balance.since!).getTime()).toBeCloseTo(ago(15).getTime(), -4);
    expect((await service().balance(ids.B)).availableCents).toBe(shareOf('B'));
  });

  it('the live split moved to A 100 %: B keeps exactly what it earned, A gets nothing more; a member who never held a share has nothing', async () => {
    if (!dbAvailable) return;
    expect((await service().balance(ids.B)).availableCents).toBe(shareOf('B'));
    expect((await service().balance(ids.A)).availableCents).toBe(shareOf('A'));
    expect(await service().balance(ids.C)).toMatchObject({ availableCents: 0, since: null });
  });
});

describe('MR-6 payout method', () => {
  it('an IBAN with a bad checksum is refused; a good one comes back masked, verified by the fake; only its last 4 digits are stored', async () => {
    if (!dbAvailable) return;
    await expect(service().saveMethod(ids.A, 'FR76 3000 6000 0112 3456 7890 188')).rejects.toBeInstanceOf(BadRequestException);
    const saved = await service().saveMethod(ids.A, IBAN);
    expect(saved).toEqual({ method: { ibanMasked: '····0189', verified: true, verificationUrl: null } });
    expect(await service().method(ids.A)).toEqual(saved);
    const row = await prisma.payoutMethod.findUniqueOrThrow({ where: { accountId: ids.A } });
    expect(JSON.stringify(row)).not.toContain('30006000');
    expect(row.ibanLast4).toBe('0189');
    // A new IBAN keeps the payout account.
    await service().saveMethod(ids.A, 'DE89 3704 0044 0532 0130 00');
    expect(await prisma.payoutMethod.findUniqueOrThrow({ where: { accountId: ids.A } })).toMatchObject({ ibanLast4: '3000', providerRef: row.providerRef });
    expect(await service().method(ids.B)).toEqual({ method: null });
  });

  it('the method change holds a per-account mutex (the provider call runs under it, never under a transaction)', async () => {
    if (!dbAvailable) return;
    redis.setNx.mockResolvedValueOnce(false);
    await expect(service().saveMethod(ids.A, IBAN)).rejects.toBeInstanceOf(ConflictException);
    expect(redis.setNx).toHaveBeenLastCalledWith(`payout-method:${ids.A}`, expect.any(String), expect.any(Number));
  });
});

describe('MR-6 « Retirer maintenant »', () => {
  it('needs a method; under the minimum it is refused with the reason', async () => {
    if (!dbAvailable) return;
    await expect(service().withdraw(ids.B, shareOf('B'))).rejects.toThrow('Ajoutez un IBAN avant de retirer vos gains.');
    await service().saveMethod(ids.D, IBAN);
    expect(await service().balance(ids.D)).toMatchObject({ availableCents: PAYOUT_MIN_CENTS - 1, blocked: 'below_minimum' });
    await expect(service().withdraw(ids.D, PAYOUT_MIN_CENTS - 1)).rejects.toThrow('Le solde minimum pour un retrait est de 10 €.');
  });

  it('the amount must be the balance the person confirmed (a balance that moved is a 409, nothing created)', async () => {
    if (!dbAvailable) return;
    await expect(service().withdraw(ids.A, shareOf('A') + 1)).rejects.toThrow('Votre solde a changé : vérifiez le nouveau montant.');
    expect(await prisma.payout.count({ where: { creatorId: ids.A } })).toBe(0);
  });

  it('settles every unpaid share at its recorded amount, queues the transfer, and debits the balance', async () => {
    if (!dbAvailable) return;
    const gross = shareOf('A');
    const row = await service().withdraw(ids.A, gross);
    expect(row).toMatchObject({ ...payoutBreakdown(gross), status: 'upcoming', paidAt: null, periodLabel: expect.any(String) });
    const items = await prisma.payoutItem.findMany({ where: { payoutId: row.id } });
    expect(items.map((i) => i.earningId).sort()).toEqual(W_EARNINGS.map((x) => ids[x.key]).sort());
    expect(items.reduce((s, i) => s + i.amountCents, 0)).toBe(gross);
    expect(queue.enqueue).toHaveBeenCalledWith('payouts', PAYOUT_JOB, { payoutId: row.id }, expect.objectContaining({ idempotencyKey: `payout-${row.id}` }));
    expect(await service().balance(ids.A)).toMatchObject({ availableCents: 0, blocked: 'in_flight' });
    ids.payoutA = row.id;
  });

  it('no double withdrawal: two at once, one wins (the in-flight unique index), the other is a 409', async () => {
    if (!dbAvailable) return;
    await service().saveMethod(ids.B, IBAN);
    const gross = shareOf('B');
    const results = await Promise.allSettled([service().withdraw(ids.B, gross), service().withdraw(ids.B, gross)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(ConflictException);
    expect(await prisma.payout.count({ where: { creatorId: ids.B } })).toBe(1);
    ids.payoutB = (results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ id: string }>).value.id;
  });
});

describe('MR-6 the payout job', () => {
  it('with the fake: the transfer is made and the payout marked paid (« Versé »), once', async () => {
    if (!dbAvailable) return;
    await worker().process({ payoutId: ids.payoutA }, job(PAYOUT_JOB));
    const paid = await prisma.payout.findUniqueOrThrow({ where: { id: ids.payoutA } });
    expect(paid).toMatchObject({ status: 'paid', providerRef: `tr_sim_${ids.payoutA}`, paidAt: expect.any(Date) });
    await worker().process({ payoutId: ids.payoutA }, job(PAYOUT_JOB)); // a re-delivered job
    expect(await prisma.payout.findUniqueOrThrow({ where: { id: ids.payoutA } })).toEqual(paid);
    const history = await service().history(ids.A, {});
    expect(history.items).toEqual([expect.objectContaining({ id: ids.payoutA, status: 'paid', netCents: paid.netCents })]);
    expect((await service().history(ids.B, {})).items.map((r) => r.id)).not.toContain(ids.payoutA); // only my own
  });

  it('refused for good by the provider: failed, its shares back in the balance; a retryable error leaves it in flight', async () => {
    if (!dbAvailable) return;
    const refusing = { ...fake, payOut: jest.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new PayoutRejectedError('closed')) };
    await expect(worker(refusing).process({ payoutId: ids.payoutB }, job(PAYOUT_JOB))).rejects.toThrow('timeout');
    expect(await prisma.payout.findUniqueOrThrow({ where: { id: ids.payoutB } })).toMatchObject({ status: 'processing' });
    await worker(refusing).process({ payoutId: ids.payoutB }, job(PAYOUT_JOB));
    expect(await prisma.payout.findUniqueOrThrow({ where: { id: ids.payoutB } })).toMatchObject({ status: 'failed', paidAt: null });
    expect(await prisma.payoutItem.count({ where: { payoutId: ids.payoutB } })).toBe(0);
    expect(await service().balance(ids.B)).toMatchObject({ availableCents: shareOf('B'), blocked: null });
    expect((await service().history(ids.B, {})).items).toEqual([expect.objectContaining({ id: ids.payoutB, status: 'failed' })]);
  });

  it('a payout someone else is paying (the mutex is taken) is retried, never paid twice', async () => {
    if (!dbAvailable) return;
    const row = await service().withdraw(ids.B, shareOf('B'));
    redis.setNx.mockResolvedValueOnce(false);
    const spy = jest.spyOn(fake, 'payOut');
    await expect(worker().process({ payoutId: row.id }, job(PAYOUT_JOB))).rejects.toThrow(/being paid/);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    await worker().process({ payoutId: row.id }, job(PAYOUT_JOB));
    expect(await prisma.payout.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'paid' });
  });
});

describe('MR-6 the automatic payout (the 1st of each month)', () => {
  it('pays what was earned before the month began, to verified methods; run again it creates nothing more', async () => {
    if (!dbAvailable) return;
    // Only this fixture's methods (the dev database is shared); the processor's job runs the same function over all.
    const mine = { accountId: { in: [ids.D, ids.E] } };
    await expect(runScheduledPayouts(prisma as never, queue as never, mine)).resolves.toBe(1);
    const made = await prisma.payout.findMany({ where: { creatorId: ids.E }, include: { items: true } });
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ grossCents: 1500, status: 'processing', destinationRef: `acct_sim_e_${tag}` });
    expect(queue.enqueue).toHaveBeenCalledWith('payouts', PAYOUT_JOB, { payoutId: made[0].id }, expect.objectContaining({ idempotencyKey: `payout-${made[0].id}` }));
    await worker().process({ payoutId: made[0].id }, job(PAYOUT_JOB));
    await expect(runScheduledPayouts(prisma as never, queue as never, mine)).resolves.toBe(0);
    expect(await prisma.payout.count({ where: { creatorId: ids.E } })).toBe(1);
    expect((await service().balance(ids.E)).availableCents).toBe(700); // this month's, for the next run
    // D is under the minimum: nothing.
    expect(await prisma.payout.count({ where: { creatorId: ids.D } })).toBe(0);
  });
});

describe('carry: dead-letter re-drive, with a FRESH job id', () => {
  it('re-queues payment events left unapplied and payouts left in flight for 10 minutes; recent or applied ones are left alone', async () => {
    if (!dbAvailable) return;
    const old = new Date(Date.now() - 15 * 60_000);
    await prisma.paymentEvent.createMany({
      data: [
        { eventId: `evt_mr6_${tag}_stuck`, type: 'invoice.paid', payload: {}, receivedAt: old },
        { eventId: `evt_mr6_${tag}_done`, type: 'invoice.paid', payload: {}, receivedAt: old, processedAt: old },
        { eventId: `evt_mr6_${tag}_fresh`, type: 'invoice.paid', payload: {} },
      ],
    });
    // A payout whose job was lost (or dead-lettered): still in flight 15 minutes later.
    const inFlight = await prisma.payout.create({
      data: { creatorId: ids.C, periodStart: old, periodEnd: old, ...payoutBreakdown(1000), requestedAt: old },
    });

    await worker().process({}, job(MONEY_REDRIVE_JOB));
    const calls = queue.enqueue.mock.calls;
    const events = calls.filter((c) => c[0] === 'stripe-events').map((c) => [c[2].eventId, c[3].idempotencyKey]);
    expect(events).toContainEqual([`evt_mr6_${tag}_stuck`, expect.stringMatching(new RegExp(`^evt_mr6_${tag}_stuck-redrive-\\d+$`))]);
    expect(events.map((e) => e[0])).not.toContain(`evt_mr6_${tag}_done`);
    expect(events.map((e) => e[0])).not.toContain(`evt_mr6_${tag}_fresh`);
    const payouts = calls.filter((c) => c[0] === 'payouts').map((c) => [c[2].payoutId, c[3].idempotencyKey]);
    expect(payouts).toContainEqual([inFlight.id, expect.stringMatching(new RegExp(`^payout-${inFlight.id}-\\d+$`))]);
    await prisma.payout.delete({ where: { id: inFlight.id } });
  });
});

describe('MR-6 history paging', () => {
  it('newest first, keyset cursor; a cursor that is not ours is a 400', async () => {
    if (!dbAvailable) return;
    const all = await service().history(ids.B, {});
    const first = await service().history(ids.B, {}, 1);
    expect(first.items).toEqual([all.items[0]]);
    expect(first.nextCursor).not.toBeNull();
    const second = await service().history(ids.B, { cursor: first.nextCursor! }, 1);
    expect(second.items).toEqual([all.items[1]]);
    await expect(service().history(ids.B, { cursor: '2026-13-40T00:00:00.000Z~x' })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('MR-6 fix round 1: the backfill strips payout account events stored before the allowlist', () => {
  it('only the ledger\'s fields stay; other events untouched; running it again changes nothing', async () => {
    if (!dbAvailable) return;
    const acct = {
      id: `evt_mr6_${tag}_acct`, type: 'account.updated', created: 1, account: 'acct_x',
      data: { object: { id: 'acct_x', object: 'account', payouts_enabled: true, individual: { first_name: 'Yuki', dob: { year: 1990 } }, tos_acceptance: { ip: '203.0.113.9' } } },
    };
    const invoice = { id: `evt_mr6_${tag}_inv`, type: 'invoice.paid', created: 1, data: { object: { id: 'in_x', amount_paid: 300 } } };
    await prisma.paymentEvent.createMany({
      data: [
        { eventId: acct.id, type: acct.type, payload: acct, processedAt: new Date() },
        { eventId: invoice.id, type: invoice.type, payload: invoice, processedAt: new Date() },
      ],
    });
    const sql = readFileSync(join(__dirname, '../../prisma/migrations/20261218200000_mr6_strip_account_events/migration.sql'), 'utf8');
    for (let run = 0; run < 2; run++) {
      await prisma.$executeRawUnsafe(sql);
      expect((await prisma.paymentEvent.findUniqueOrThrow({ where: { eventId: acct.id } })).payload).toEqual({
        id: acct.id, type: 'account.updated', created: 1, account: 'acct_x', data: { object: { id: 'acct_x', object: 'account', payouts_enabled: true } },
      });
      expect((await prisma.paymentEvent.findUniqueOrThrow({ where: { eventId: invoice.id } })).payload).toEqual(invoice);
    }
  });
});
