/**
 * MR-1 money path against a REAL Postgres: a mocked Prisma cannot prove that two concurrent deliveries
 * of one event write one earning (the row claim), that the partial unique index holds, or that an earning
 * keeps the split version it was earned under after the group changes.
 *
 * Skips when the database is unreachable (same gate as scenario-compaction.integration.spec.ts). Run it
 * with the dev stack up and DIRECT_DATABASE_URL pointing at the project's Postgres.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { StripeEventsProcessor } from '../queue/processors/stripe-events.processor';
import { PaymentEventsService } from './payment-events.service';
import { createPaymentProvider } from './payment-provider';
import { applyPaymentEvent, renewLapsedSimulated, snapshotSplit } from './ledger';
import { MembersService } from '../projects/members.service';
import { SubscriptionsService } from './subscriptions.service';
import { isActiveSupporter } from './entitlement';
import { dbUnreachable } from '../prisma/db-gate';

// The E&P database is on :5436; :5433 is another project's Postgres, never written to from here.
process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

const prisma = new PrismaClient();
let dbAvailable = false;
const tag = randomUUID().slice(0, 8);
const ids = { owner: '', coauthor: '', fan: '', work: '', project: '', tier: '', sub: '', coauthorRow: '', ownerRow: '' };
const eventIds: string[] = [];

const notifications = { create: jest.fn().mockResolvedValue({}) };
const provider = createPaymentProvider({ WEB_ORIGIN: 'http://localhost:3000' });
const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
const processor = new StripeEventsProcessor(prisma as never, notifications as never, queue as never, provider);
const ingestion = new PaymentEventsService(prisma as never, queue as never, provider);

function invoicePaid(invoiceId: string, amount: number, created = Math.floor(Date.now() / 1000)) {
  const id = `evt_it_${randomUUID()}`;
  eventIds.push(id);
  return {
    id,
    object: 'event',
    type: 'invoice.paid',
    created,
    data: {
      object: {
        id: invoiceId,
        amount_paid: amount,
        currency: 'eur',
        parent: { subscription_details: { subscription: `sub_it_${tag}`, metadata: { subscriptionId: ids.sub, tierId: ids.tier } } },
        lines: { data: [{ period: { end: Math.floor(Date.now() / 1000) + 2_592_000 } }] },
      },
    },
  };
}

/** Through the real webhook path (signature, raw store, dedupe) — the queue is the only stand-in. */
async function deliver(event: object) {
  const payload = JSON.stringify(event);
  await ingestion.ingest(Buffer.from(payload), provider.signEvent(payload));
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('payments.integration');
    return;
  }
  const account = (name: string) =>
    prisma.account.create({ data: { displayName: name, email: `mr1-${name}-${tag}@example.test`, passwordHash: 'x', profileSlug: `mr1-${name}-${tag}` } });
  const [owner, coauthor, fan] = await Promise.all([account('owner'), account('coauthor'), account('fan')]);
  const work = await prisma.work.create({ data: { slug: `mr1-${tag}`, title: 'MR-1', genre: 'Seinen', publishedAt: new Date() } });
  const project = await prisma.project.create({ data: { ownerId: owner.id, title: 'MR-1', slug: `mr1-${tag}`, workId: work.id } });
  const ownerRow = await prisma.workCreator.create({ data: { workId: work.id, accountId: owner.id, role: 'scenariste', groupRole: 'leader', sharePct: 60 } });
  const coauthorRow = await prisma.workCreator.create({ data: { workId: work.id, accountId: coauthor.id, role: 'dessinateur', order: 1, sharePct: 40 } });
  const tier = await prisma.supportTier.create({ data: { scope: 'project', scopeId: work.id, name: 'Mécène', priceCents: 1200 } });
  const sub = await prisma.subscription.create({ data: { supporterId: fan.id, scope: 'project', scopeId: work.id, tierId: tier.id } });
  // What projects.service create does in its transaction: version 1 of the split (60 / 40 here).
  await snapshotSplit(prisma as never, 'project', work.id);
  Object.assign(ids, {
    owner: owner.id,
    coauthor: coauthor.id,
    fan: fan.id,
    work: work.id,
    project: project.id,
    tier: tier.id,
    sub: sub.id,
    ownerRow: ownerRow.id,
    coauthorRow: coauthorRow.id,
  });
});

afterAll(async () => {
  if (dbAvailable && ids.work) {
    // MR-7: the payer's side of each charge goes first (it points at the earning).
    await prisma.refund.deleteMany({ where: { payment: { scopeId: ids.work } } });
    await prisma.payment.deleteMany({ where: { scopeId: ids.work } });
    await prisma.earning.deleteMany({ where: { scopeId: ids.work } });
    await prisma.donation.deleteMany({ where: { scopeId: ids.work } });
    await prisma.revenueSplit.deleteMany({ where: { scopeId: ids.work } });
    await prisma.paymentEvent.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.subscription.deleteMany({ where: { scopeId: ids.work } });
    await prisma.supportTier.deleteMany({ where: { scopeId: ids.work } });
    await prisma.workCreator.deleteMany({ where: { workId: ids.work } });
    await prisma.project.delete({ where: { id: ids.project } }).catch(() => undefined);
    await prisma.work.delete({ where: { id: ids.work } }).catch(() => undefined);
    await prisma.userActionLog.deleteMany({ where: { actorId: { in: [ids.owner, ids.coauthor, ids.fan] } } });
    await prisma.account.deleteMany({ where: { id: { in: [ids.owner, ids.coauthor, ids.fan] } } });
  }
  await prisma.$disconnect();
});

describe('MR-1 money path (real Postgres)', () => {
  it('a duplicate webhook, delivered twice and processed concurrently, writes ONE earning', async () => {
    if (!dbAvailable) return;
    const event = invoicePaid(`in_it_1_${tag}`, 1200);
    await deliver(event);
    await deliver(event); // provider redelivery

    expect(await prisma.paymentEvent.count({ where: { eventId: event.id } })).toBe(1);
    // Two workers racing on the same job + a third late one.
    await Promise.all([processor.process({ eventId: event.id }, {} as never), processor.process({ eventId: event.id }, {} as never)]);
    await processor.process({ eventId: event.id }, {} as never);

    const earnings = await prisma.earning.findMany({ where: { scopeId: ids.work }, include: { split: true } });
    expect(earnings).toHaveLength(1);
    expect(earnings[0]).toMatchObject({ amountCents: 1200, providerRef: `in_it_1_${tag}`, subscriptionId: ids.sub });
    expect(earnings[0].split.version).toBe(1);
    const shares = earnings[0].split.shares as { accountId: string; pct: number }[];
    expect(Object.fromEntries(shares.map((s) => [s.accountId, s.pct]))).toEqual({ [ids.owner]: 60, [ids.coauthor]: 40 });

    const sub = await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } });
    expect(sub.status).toBe('active');
    expect(sub.currentPeriodEnd).not.toBeNull();
    expect(notifications.create).toHaveBeenCalledTimes(1); // first activation only
  });

  it('EARNED before a removal, APPLIED after it (queue lag, retry, dead-letter replay): the old version, the co-author keeps 40 %', async () => {
    if (!dbAvailable) return;
    const earned = invoicePaid(`in_it_2_${tag}`, 1200); // paid now…
    await deliver(earned); // …stored and enqueued, but the worker has not run yet

    // CS-10 revocation through the real service: pins v1 and versions v2 (owner 100 %) in its transaction.
    await new MembersService(prisma as never, { create: jest.fn().mockResolvedValue(null) } as never, { incrOrThrow: async () => 1, expire: async () => undefined } as never).revokeMember(ids.owner, ids.coauthorRow);
    await processor.process({ eventId: earned.id }, {} as never); // applied after the removal

    const lagged = await prisma.earning.findUniqueOrThrow({ where: { providerRef: `in_it_2_${tag}` }, include: { split: true } });
    expect(lagged.split.version).toBe(1);
    const v1 = lagged.split.shares as { accountId: string; pct: number }[];
    expect(v1.find((x) => x.accountId === ids.coauthor)?.pct).toBe(40);

    // Money earned AFTER the removal goes by the new split.
    const later = invoicePaid(`in_it_3_${tag}`, 1200, Math.ceil(Date.now() / 1000) + 2);
    await deliver(later);
    await processor.process({ eventId: later.id }, {} as never);
    const after = await prisma.earning.findUniqueOrThrow({ where: { providerRef: `in_it_3_${tag}` }, include: { split: true } });
    expect(after.split.version).toBe(2);
    expect(after.split.shares).toEqual([{ accountId: ids.owner, pct: 100 }]);
    expect(notifications.create).toHaveBeenCalledTimes(1); // renewals are not new supporters
  });

  it('the same invoice re-sent under a new event id is not counted twice', async () => {
    if (!dbAvailable) return;
    const again = invoicePaid(`in_it_2_${tag}`, 1200);
    await deliver(again);
    await processor.process({ eventId: again.id }, {} as never);
    expect(await prisma.earning.count({ where: { scopeId: ids.work } })).toBe(3);
  });

  it('the database refuses a second ACTIVE, or a second PENDING, subscription on the same scope', async () => {
    if (!dbAvailable) return;
    await expect(
      prisma.subscription.create({ data: { supporterId: ids.fan, scope: 'project', scopeId: ids.work, tierId: ids.tier, status: 'active' } }),
    ).rejects.toThrow();
    await prisma.subscription.create({ data: { supporterId: ids.coauthor, scope: 'project', scopeId: ids.work, tierId: ids.tier } });
    await expect(
      prisma.subscription.create({ data: { supporterId: ids.coauthor, scope: 'project', scopeId: ids.work, tierId: ids.tier } }),
    ).rejects.toThrow();
  });
});

describe('MR-3 donations on the same money path (real Postgres)', () => {
  function sessionEvent(type: string, donationId: string, paymentIntent: string) {
    const id = `evt_it_${randomUUID()}`;
    eventIds.push(id);
    return {
      id,
      object: 'event',
      type,
      created: Math.ceil(Date.now() / 1000) + 3, // after the MR-1 revocation above: split v2 is in force
      data: {
        object: {
          id: `cs_it_${tag}`,
          object: 'checkout.session',
          mode: 'payment',
          payment_status: 'paid',
          amount_total: 2000,
          currency: 'eur',
          metadata: { donationId },
          payment_intent: paymentIntent,
        },
      },
    };
  }

  it('completed + async_payment_succeeded + a redelivery, processed concurrently: ONE donation earning on the version in force when paid', async () => {
    if (!dbAvailable) return;
    const donation = await prisma.donation.create({
      data: { donorId: ids.fan, scope: 'project', scopeId: ids.work, amountCents: 2000, message: 'Merci pour la planche de la pluie !' },
    });
    const completed = sessionEvent('checkout.session.completed', donation.id, `pi_it_${tag}`);
    const async = sessionEvent('checkout.session.async_payment_succeeded', donation.id, `pi_it_${tag}`);
    await deliver(completed);
    await deliver(completed);
    await deliver(async);
    await Promise.all([
      processor.process({ eventId: completed.id }, {} as never),
      processor.process({ eventId: completed.id }, {} as never),
      processor.process({ eventId: async.id }, {} as never),
    ]);

    const earnings = await prisma.earning.findMany({ where: { donationId: donation.id }, include: { split: true } });
    expect(earnings).toHaveLength(1);
    expect(earnings[0]).toMatchObject({ kind: 'donation', amountCents: 2000, providerRef: `pi_it_${tag}`, scopeId: ids.work });
    expect(earnings[0].split.version).toBe(2);
    const paid = await prisma.donation.findUniqueOrThrow({ where: { id: donation.id } });
    expect(paid).toMatchObject({ status: 'paid', providerRef: `pi_it_${tag}`, checkoutRef: null });
    expect(paid.paidAt).not.toBeNull();
  });

  it('the database refuses a donation of 0 €', async () => {
    if (!dbAvailable) return;
    await expect(prisma.donation.create({ data: { donorId: ids.fan, scope: 'project', scopeId: ids.work, amountCents: 0 } })).rejects.toThrow();
  });
});

describe('MR-4 subscriptions management on the same money path (real Postgres, the fake provider)', () => {
  // The fake's pending « confirmation requise » lives in Redis; an in-memory stand-in here.
  const store = new Map<string, string>();
  const redis = {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => void store.set(k, v),
    del: async (k: string) => void store.delete(k),
    setNx: async (k: string, v: string) => (store.has(k) ? false : (store.set(k, v), true)),
    delIfEquals: async (k: string, v: string) => void (store.get(k) === v && store.delete(k)),
  };
  /** The PATCH body: the preview the supporter saw. */
  const seen = (p: { tier: { id: string; priceCents: number }; prorationDate: number; amountDueCents: number }) => ({
    tierId: p.tier.id,
    prorationDate: p.prorationDate,
    expectedAmountCents: p.amountDueCents,
    expectedPriceCents: p.tier.priceCents,
    // MR-7: an upgrade charged at once comes with the waiver of withdrawal (the supporter ticks it in the dialog).
    ...(p.amountDueCents > 0 && { withdrawalWaiver: true as const }),
  });
  // The API's own action-log writes (a stand-in); the worker's go to the real table, in the event's transaction.
  const apiLog = { record: jest.fn().mockResolvedValue(undefined) };
  const changesLogged = () => prisma.userActionLog.count({ where: { actorId: ids.fan, action: 'subscription_change' } });
  const service = () =>
    new SubscriptionsService(
      prisma as never,
      provider,
      ingestion,
      { assertMayView18Plus: jest.fn() } as never,
      { hiddenContent: jest.fn().mockResolvedValue(null) } as never,
      redis as never,
      apiLog as never,
    );
  /** The event the service just pushed through the webhook path (the queue is the stand-in). */
  const lastEnqueued = () => {
    const id = (queue.enqueue.mock.calls.at(-1) as unknown[])[2] as { eventId: string };
    eventIds.push(id.eventId);
    return id.eventId;
  };
  const tier = (name: string, priceCents: number) => prisma.supportTier.create({ data: { scope: 'project', scopeId: ids.work, name, priceCents } });

  it('cancel = the future only: access runs to the paid period end, recorded earnings untouched; resume renews again', async () => {
    if (!dbAvailable) return;
    const before = await prisma.earning.count({ where: { scopeId: ids.work } });
    const cancelled = await service().cancel(ids.fan, ids.sub);
    expect(cancelled.status).toBe('cancelled');
    expect(await isActiveSupporter(prisma, ids.fan, 'project', ids.work)).toBe(true);
    expect(await prisma.earning.count({ where: { scopeId: ids.work } })).toBe(before);
    // Held while it runs: no second subscription beside it.
    await expect(service().create(ids.fan, { scope: 'project', scopeId: ids.work, tierId: ids.tier, withdrawalWaiver: true })).rejects.toThrow(/Mes abonnements/);

    const resumed = await service().resume(ids.fan, ids.sub);
    expect(resumed).toMatchObject({ status: 'active', cancelledAt: null });
  });

  it('upgrade: the amount previewed is the amount charged, an Earning on the split in force NOW; the tier moves', async () => {
    if (!dbAvailable) return;
    const atelier = await tier('Atelier', 2500);
    // Provider events carry whole seconds: step past the second of the MR-1 revocation above (v2).
    await new Promise((r) => setTimeout(r, 1100));
    const preview = await service().previewTierChange(ids.fan, ids.sub, atelier.id);
    expect(preview.when).toBe('now');
    const { subscription, confirmUrl } = await service().changeTier(ids.fan, ids.sub, seen(preview));
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } })).withdrawalWaivedAt).toEqual(expect.any(Date)); // its waiver, timestamped
    expect(confirmUrl).toBeNull();
    expect(subscription.tier.id).toBe(atelier.id);
    await processor.process({ eventId: lastEnqueued() }, {} as never);

    const proration = await prisma.earning.findFirstOrThrow({ where: { subscriptionId: ids.sub }, orderBy: { createdAt: 'desc' }, include: { split: true } });
    expect(proration.amountCents).toBe(preview.amountDueCents); // stated before commitment = charged
    expect(proration.split.version).toBe(2); // after the MR-1 revocation: earned now, attributed now
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } })).toMatchObject({ status: 'active', tierId: atelier.id });
    // AD-10: the API moved the tier, so the API logged it; the invoice found it moved and logged nothing.
    expect(apiLog.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: ids.fan, action: 'subscription_change' }));
    expect(await changesLogged()).toBe(0);
  });

  it('DSP2 with the fake (from 30 €): « confirmation requise », nothing moves until its page pays; then the invoice moves the tier', async () => {
    if (!dbAvailable) return;
    const grand = await tier('Grand mécénat', 9900);
    const preview = await service().previewTierChange(ids.fan, ids.sub, grand.id);
    expect(preview.amountDueCents).toBeGreaterThanOrEqual(3000);
    const { confirmUrl } = await service().changeTier(ids.fan, ids.sub, seen(preview));
    expect(confirmUrl).toMatch(/\/soutenir\/paiement-simule\?/);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } })).tierId).not.toBe(grand.id);

    const session = new URL(confirmUrl!).searchParams.get('session')!;
    await service().paySimulated(ids.fan, session);
    apiLog.record.mockClear();
    const eventId = lastEnqueued();
    await processor.process({ eventId }, {} as never);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } })).tierId).toBe(grand.id);
    // AD-10: the bank-confirmed upgrade is the supporter's change, logged once by the worker; a redelivery adds nothing.
    expect(apiLog.record).not.toHaveBeenCalled();
    expect(await changesLogged()).toBe(1);
    await processor.process({ eventId }, {} as never);
    expect(await changesLogged()).toBe(1);
    expect(await prisma.earning.findUnique({ where: { providerRef: `in_sim_${session}` } })).toMatchObject({ amountCents: preview.amountDueCents });
  });

  it('DOWNGRADE at the period end: perks kept until then, nothing charged; the renewal (the fake\'s, as the provider\'s) lands it and bills its price', async () => {
    if (!dbAvailable) return;
    const before = await prisma.earning.count({ where: { subscriptionId: ids.sub } });
    const current = (await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } })).tierId;
    const preview = await service().previewTierChange(ids.fan, ids.sub, ids.tier); // back to Mécène 12 €
    expect(preview).toMatchObject({ when: 'renewal', amountDueCents: 0 });
    const { subscription } = await service().changeTier(ids.fan, ids.sub, seen(preview));
    expect(subscription).toMatchObject({ tier: { id: current }, nextTier: { id: ids.tier } });
    expect(await prisma.earning.count({ where: { subscriptionId: ids.sub } })).toBe(before);

    // The paid period ends: the fake's renewal job.
    const lapsedAt = new Date(Date.now() - 60_000);
    await prisma.subscription.update({ where: { id: ids.sub }, data: { currentPeriodEnd: lapsedAt } });
    expect(await renewLapsedSimulated(prisma, { id: ids.sub })).toBe(1);
    expect(await renewLapsedSimulated(prisma, { id: ids.sub })).toBe(0); // the next period is not due yet
    eventIds.push(`evt_sim_renew_${ids.sub}_${Math.floor(lapsedAt.getTime() / 1000)}`);
    const renewed = await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } });
    expect(renewed).toMatchObject({ status: 'active', tierId: ids.tier, nextTierId: null });
    expect(renewed.currentPeriodEnd!.getTime()).toBeGreaterThan(Date.now());
    expect(await prisma.earning.findUnique({ where: { providerRef: `in_sim_renew_${ids.sub}_${Math.floor(lapsedAt.getTime() / 1000)}` } })).toMatchObject({ amountCents: 1200 });
  });

  it('the MR-1 carry: a lapsed fake subscription is renewed on the way in (access back), never a 409 while access is closed', async () => {
    if (!dbAvailable) return;
    // Another period than the one renewed above (a renewal is keyed on the period it renews), and past the
    // renewal grace (access closed).
    const lapsedAt = new Date(Date.now() - 3 * 3600 * 1000);
    await prisma.subscription.update({ where: { id: ids.sub }, data: { currentPeriodEnd: lapsedAt } });
    eventIds.push(`evt_sim_renew_${ids.sub}_${Math.floor(lapsedAt.getTime() / 1000)}`);
    expect(await isActiveSupporter(prisma, ids.fan, 'project', ids.work)).toBe(false);
    await expect(service().create(ids.fan, { scope: 'project', scopeId: ids.work, tierId: ids.tier, withdrawalWaiver: true })).rejects.toThrow('Vous soutenez déjà avec un abonnement actif.');
    expect(await isActiveSupporter(prisma, ids.fan, 'project', ids.work)).toBe(true);
  });

  it('the worker vs a concurrent cancel: the cancel survives (the worker locks the row before it reads it)', async () => {
    if (!dbAvailable) return;
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } });
    expect(sub.status).toBe('active');
    const end = Math.floor(sub.currentPeriodEnd!.getTime() / 1000);
    const renewal = {
      id: `evt_it_${randomUUID()}`,
      type: 'invoice.paid',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: `in_it_race_${tag}`,
          amount_paid: 1200,
          currency: 'eur',
          parent: { subscription_details: { subscription: sub.providerRef, metadata: { subscriptionId: sub.id, tierId: sub.tierId } } },
          lines: { data: [{ period: { end: end + 30 * 24 * 3600 } }] },
        },
      },
    };
    // A worker that has read the row and is slow to write it back (its write waits for `release`).
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const bind = <T extends object>(o: T, k: string | symbol) => {
      const v = Reflect.get(o, k);
      return typeof v === 'function' ? v.bind(o) : v;
    };
    const worker = prisma.$transaction(
      async (tx) => {
        const slow = new Proxy(tx, {
          get: (t, k) =>
            k !== 'subscription'
              ? bind(t, k)
              : new Proxy(t.subscription, {
                  get: (d, q) => (q === 'update' ? async (a: unknown) => (await gate, (d.update as (x: unknown) => unknown)(a)) : bind(d, q)),
                }),
        });
        await applyPaymentEvent(slow as never, renewal as never);
      },
      { timeout: 10_000 },
    );
    await new Promise((r) => setTimeout(r, 200)); // the worker holds the row and has read « active »
    const cancelling = service().cancel(ids.fan, ids.sub); // its guarded update waits for the worker
    await new Promise((r) => setTimeout(r, 200));
    release();
    await Promise.all([worker, cancelling]);
    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } });
    expect(after.status).toBe('cancelled'); // never overwritten back to active
    expect(after.currentPeriodEnd!.getTime()).toBe((end + 30 * 24 * 3600) * 1000); // the renewal landed too
    await service().resume(ids.fan, ids.sub); // as it was, for the next test
  });

  it('the provider ended a subscription (customer.subscription.deleted): cancelled, idempotently', async () => {
    if (!dbAvailable) return;
    const live = await prisma.subscription.findFirstOrThrow({ where: { supporterId: ids.fan, scopeId: ids.work, status: 'active' } });
    const id = `evt_it_${randomUUID()}`;
    eventIds.push(id);
    const ended = { id, object: 'event', type: 'customer.subscription.deleted', created: Math.floor(Date.now() / 1000), data: { object: { id: live.providerRef, canceled_at: null, metadata: { subscriptionId: live.id } } } };
    await deliver(ended);
    await deliver(ended);
    await Promise.all([processor.process({ eventId: id }, {} as never), processor.process({ eventId: id }, {} as never)]);
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: live.id } })).toMatchObject({ status: 'cancelled' });
  });
});
