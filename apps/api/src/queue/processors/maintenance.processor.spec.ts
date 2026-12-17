/**
 * MaintenanceProcessor unit tests (F-25). Prisma, PrivacyService and MediaService are mocked;
 * the assertions are on the exact `where` filters and cutoffs the sweeps issue.
 */
import type { Job } from 'bullmq';
import { MaintenanceProcessor, SUPPORT_REPLY_SWEEP_JOB } from './maintenance.processor';
import { ACTIVITY_DIGEST_JOB } from '../../notifications/activity-digest';
import { SWEEP_PAGE, SWEEP_RUN_CAP } from '../../maintenance/sweep';
import * as Y from 'yjs';
import { VIEW_AS_END_JOB } from '../../auth/view-as.service';

const DAY = 24 * 60 * 60 * 1000;

function tokenModel() {
  return { findMany: jest.fn().mockResolvedValue([]), deleteMany: jest.fn().mockResolvedValue({ count: 0 }) };
}

function makePrisma() {
  const prisma: any = {
    emailVerificationToken: tokenModel(),
    passwordResetToken: tokenModel(),
    emailChangeToken: tokenModel(),
    notification: tokenModel(),
    scenarioUpdate: tokenModel(),
    scenarioDocument: { findUnique: jest.fn().mockResolvedValue({ ydocState: null }), update: jest.fn().mockResolvedValue({}) },
    event: tokenModel(), // F-23 B14
    userActionLog: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn().mockResolvedValue({ count: 0 }), deleteMany: jest.fn() }, // AD-10 retention
    project: tokenModel(), // CS-16 purge scan
    projectJob: tokenModel(), // CS-9 5F exports past their TTL
    supportTicket: tokenModel(), // AD-14 retention
    supportTicketEvent: tokenModel(), // AD-14 pending replies
    contest: { findMany: jest.fn().mockResolvedValue([]) }, // PE-6 results sweep
    article: { findMany: jest.fn().mockResolvedValue([]) }, // AD-8 scheduled publication
    chapter: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn().mockResolvedValue({ count: 0 }) }, // CS-11 held releases
    $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
    $queryRaw: jest.fn().mockResolvedValue([]), // CS-9 orphan job files
  };
  return prisma;
}

function rows(n: number, from = 0) {
  return Array.from({ length: n }, (_, i) => ({ id: `id-${from + i}` }));
}

describe('MaintenanceProcessor (F-25)', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let privacy: { purgeExpiredExports: jest.Mock };
  let media: { cleanupOrphans: jest.Mock };
  let processor: MaintenanceProcessor;

  beforeEach(() => {
    prisma = makePrisma();
    privacy = { purgeExpiredExports: jest.fn().mockResolvedValue(0) };
    media = { cleanupOrphans: jest.fn().mockResolvedValue(0) };
    processor = new MaintenanceProcessor(prisma as never, privacy as never, media as never, { enqueue: jest.fn() } as never, { followerIds: jest.fn().mockResolvedValue({ ids: [], nextCursor: null }) } as never, { blockedPairIds: jest.fn().mockResolvedValue(new Set()) } as never);
    jest.spyOn(processor['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(processor['logger'], 'error').mockImplementation(() => undefined);
  });

  it('CS-11 · the */10 sweep re-checks the releases held for rights consents (paged, held ones only)', async () => {
    await processor.process({}, { name: 'contest-results-sweep' } as Job);
    expect(prisma.chapter.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { status: 'scheduled', rightsHeldAt: { not: null } }, take: 200 }));
  });

  it('CS-11 · the held-release re-check resumes from the cursor kept in Redis, and clears it at the end', async () => {
    const redis = { get: jest.fn().mockResolvedValue('ch-9'), set: jest.fn().mockResolvedValue(undefined), del: jest.fn().mockResolvedValue(undefined) };
    const p = new MaintenanceProcessor(prisma as never, privacy as never, media as never, { enqueue: jest.fn() } as never, { followerIds: jest.fn() } as never, { blockedPairIds: jest.fn() } as never, redis as never);
    await p.process({}, { name: 'contest-results-sweep' } as Job);
    expect(prisma.chapter.findMany.mock.calls[0][0].where).toMatchObject({ id: { gt: 'ch-9' } });
    expect(redis.del).toHaveBeenCalledWith('cs11:unhold-cursor');
  });

  it('CS-9 · the nightly gc expires the project exports past their TTL', async () => {
    await processor.process({}, { name: 'gc' } as Job);
    const where = prisma.projectJob.findMany.mock.calls[0][0].where;
    expect(Date.now() - where.createdAt.lt.getTime()).toBeGreaterThanOrEqual(7 * DAY - 1000);
    expect((prisma.$queryRaw.mock.calls.map((c: unknown[]) => (c[0] as string[]).join('?')) as string[]).some((q) => q.includes(`variants ? 'projectJob'`))).toBe(true);
  });

  it('targets the maintenance queue', () => {
    expect(processor.queue).toBe('maintenance');
  });

  it('Studio 5F · a `chapter-release` job releases the chapter instead of running the sweeps', async () => {
    prisma.chapter = {
      findUnique: jest.fn().mockResolvedValue({ id: 'ch-1', workId: 'w-1', status: 'scheduled', publishAt: new Date(Date.now() - 1000) }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(1),
      findFirst: jest.fn().mockResolvedValue(null),
    };
    prisma.project = { findFirst: jest.fn().mockResolvedValue({ id: 'p-1' }), updateMany: jest.fn().mockResolvedValue({ count: 1 }) };
    prisma.$queryRaw = jest.fn().mockResolvedValue([{ id: 'p-1' }]); // CS-11: the Project / Work locks of the release transaction
    prisma.work = { update: jest.fn().mockResolvedValue({}) };
    prisma.workCreator = { findMany: jest.fn().mockResolvedValue([]) }; // CS-11 rights: solo, never held
    prisma.rightsAgreement = { findMany: jest.fn().mockResolvedValue([]) };
    prisma.rightsConsent = { findMany: jest.fn().mockResolvedValue([]) };
    await processor.process({ chapterId: 'ch-1', publishAt: new Date().toISOString(), notifyFollowers: false }, { name: 'chapter-release' } as Job);
    expect(prisma.chapter.updateMany).toHaveBeenCalled();
    expect(prisma.emailVerificationToken.findMany).not.toHaveBeenCalled();
  });

  // ── B4 · auth-tokens ────────────────────────────────────────────────────────

  it('B4 · deletes expired rows from the three token models', async () => {
    prisma.passwordResetToken.findMany.mockResolvedValueOnce(rows(2));
    prisma.passwordResetToken.deleteMany.mockResolvedValueOnce({ count: 2 });

    await processor.process({}, {} as Job);

    for (const model of [prisma.emailVerificationToken, prisma.passwordResetToken, prisma.emailChangeToken]) {
      expect(model.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ expiresAt: { lt: expect.any(Date) } }),
          take: SWEEP_PAGE,
          orderBy: { id: 'asc' },
        }),
      );
    }
    expect(prisma.passwordResetToken.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['id-0', 'id-1'] } },
    });
  });

  it('B4 · a live token is out of the filter (cutoff is now, not a padded one)', async () => {
    const before = Date.now();
    await processor.process({}, {} as Job);
    const { where } = prisma.emailVerificationToken.findMany.mock.calls[0][0];
    expect(where.expiresAt.lt.getTime()).toBeGreaterThanOrEqual(before);
    expect(where.expiresAt.lt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  // ── B5/B8 + B11 · delegation, never a second implementation ─────────────────

  it('AD-14 · the pending support replies run on their own 10-minute job, through EmailService; the nightly gc only purges anonymous tickets', async () => {
    const email = { send: jest.fn().mockResolvedValue(undefined) };
    const p = new MaintenanceProcessor(prisma as never, privacy as never, media as never, { enqueue: jest.fn() } as never, {} as never, {} as never, undefined, email as never);
    jest.spyOn(p['logger'], 'log').mockImplementation(() => undefined);
    prisma.supportTicketEvent.findMany.mockResolvedValueOnce([{ id: 'ev1', body: 'Merci', ticket: { name: 'Yuki', email: 'y@example.com', message: 'm' } }]);
    prisma.supportTicketEvent.update = jest.fn().mockResolvedValue({});
    await p.process({}, { name: SUPPORT_REPLY_SWEEP_JOB } as Job);
    expect(email.send).toHaveBeenCalledWith('support_reply', 'y@example.com', expect.any(Object), { idempotencyKey: 'support-reply-ev1' });
    prisma.supportTicketEvent.findMany.mockClear();
    await processor.process({}, {} as Job);
    expect(prisma.supportTicketEvent.findMany).not.toHaveBeenCalled();
    expect(prisma.supportTicket.findMany).toHaveBeenCalled();
  });

  it('Task 25 · the delayed view-as-end job writes the end row of a session nobody ended (through ActionLogService)', async () => {
    const redis = { getOrThrow: jest.fn().mockResolvedValue(null), delIfEquals: jest.fn() };
    const actionLog = { recordOrFail: jest.fn().mockResolvedValue(undefined) };
    (prisma as Record<string, unknown>).userActionLog = { findFirst: jest.fn().mockResolvedValue(null) };
    (prisma as Record<string, unknown>).account = { findUnique: jest.fn().mockResolvedValue({ role: 'admin', deletedAt: null }) };
    const p = new MaintenanceProcessor(prisma as never, privacy as never, media as never, { enqueue: jest.fn() } as never, {} as never, {} as never, redis as never, undefined, actionLog as never);
    await p.process({ jti: 'j1', sid: 's1', adminId: 'a1', targetId: 't1', startedAt: 1, expiresAt: 2 }, { name: VIEW_AS_END_JOB } as Job);
    expect(actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'a1', action: 'admin_view_as_end', metadata: expect.objectContaining({ reason: 'expired', sessionId: 's1' }) }));
    // A wiring gap fails the job loudly instead of skipping the row.
    const bare = new MaintenanceProcessor(prisma as never, privacy as never, media as never, { enqueue: jest.fn() } as never, {} as never, {} as never);
    await expect(bare.process({}, { name: VIEW_AS_END_JOB } as Job)).rejects.toThrow(/view-as-end/);
  });

  it('F-16 · the weekly digest job runs one digest page through EmailService, never inside the nightly gc', async () => {
    const email = { send: jest.fn().mockResolvedValue(undefined) };
    const redis = { zrangeByLexAfter: jest.fn().mockResolvedValue([]), hgetall: jest.fn() };
    const p = new MaintenanceProcessor(prisma as never, privacy as never, media as never, { enqueue: jest.fn() } as never, {} as never, {} as never, redis as never, email as never);
    (prisma as unknown as { notification: { groupBy: jest.Mock } }).notification.groupBy = jest.fn().mockResolvedValue([]);
    await p.process({}, { name: ACTIVITY_DIGEST_JOB } as Job);
    expect((prisma as unknown as { notification: { groupBy: jest.Mock } }).notification.groupBy).toHaveBeenCalledTimes(1);
    await expect(processor.process({}, { name: ACTIVITY_DIGEST_JOB } as Job)).rejects.toThrow(/EmailService is not wired/);
  });

  it('AD-14 · without EmailService the support-reply job rejects (a wiring gap is visible, not a silent skip)', async () => {
    await expect(processor.process({}, { name: SUPPORT_REPLY_SWEEP_JOB } as Job)).rejects.toThrow(/EmailService is not wired/);
  });

  it('B8 · delegates the data-exports sweep to the existing PrivacyService.purgeExpiredExports()', async () => {
    await processor.process({}, {} as Job);
    expect(privacy.purgeExpiredExports).toHaveBeenCalledTimes(1);
  });

  it('B11 · delegates the media-orphans sweep to MediaService.cleanupOrphans()', async () => {
    await processor.process({}, {} as Job);
    expect(media.cleanupOrphans).toHaveBeenCalledTimes(1);
  });

  // ── B6/B9 · notifications ───────────────────────────────────────────────────

  it('B6+B9 · sweeps READ notifications older than 90 days, never unread ones', async () => {
    await processor.process({}, {} as Job);

    const { where } = prisma.notification.findMany.mock.calls[0][0];
    expect(where.readAt).toEqual({ not: null }); // B9 — an unread aged row is not matched
    const cutoff = (where.createdAt.lt as Date).getTime();
    expect(Math.round((Date.now() - cutoff) / DAY)).toBe(90);
  });

  // ── B7 · scenario updates ───────────────────────────────────────────────────

  it('B7 · deletes a 31-day-old update, keeps a 29-day-old one, and reads no document', async () => {
    prisma.scenarioUpdate.findMany.mockResolvedValueOnce([{ id: 'sup-1' }, { id: 'sup-2' }]);
    prisma.scenarioUpdate.deleteMany.mockResolvedValueOnce({ count: 2 });

    await processor.process({}, {} as Job);

    const { where, select } = prisma.scenarioUpdate.findMany.mock.calls[0][0];
    const cutoff = (where.createdAt.lt as Date).getTime();
    expect(cutoff).toBeGreaterThan(Date.now() - 31 * DAY); // a 31-day-old row is past the cutoff → swept
    expect(cutoff).toBeLessThan(Date.now() - 29 * DAY); //    a 29-day-old row is not → survives
    expect(select).toEqual({ id: true }); // no `document` relation: the where is the whole predicate
    // every fetched row is doomed — no post-query filter
    expect(prisma.scenarioUpdate.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['sup-1', 'sup-2'] } },
    });
  });

  // ── B10/D-1 · bounded, cursor-paged loops ───────────────────────────────────

  it('B10/D-1 · pages by the last FETCHED id and stops when a page comes back short', async () => {
    prisma.emailVerificationToken.findMany
      .mockResolvedValueOnce(rows(SWEEP_PAGE))
      .mockResolvedValueOnce(rows(3, SWEEP_PAGE));
    prisma.emailVerificationToken.deleteMany.mockResolvedValue({ count: 1 });

    await processor.process({}, {} as Job);

    expect(prisma.emailVerificationToken.findMany).toHaveBeenCalledTimes(2);
    const second = prisma.emailVerificationToken.findMany.mock.calls[1][0];
    expect(second.where.id).toEqual({ gt: `id-${SWEEP_PAGE - 1}` });
  });

  it('B10/D-1 · a never-ending backlog stops at the run cap, cursor following the last fetched id', async () => {
    prisma.scenarioUpdate.findMany.mockImplementation(({ where }: { where: { id?: { gt: string } } }) => {
      const from = where.id ? Number(where.id.gt.split('-')[1]) + 1 : 0;
      return Promise.resolve(rows(SWEEP_PAGE, from));
    });

    await processor.process({}, {} as Job);

    expect(prisma.scenarioUpdate.findMany).toHaveBeenCalledTimes(SWEEP_RUN_CAP / SWEEP_PAGE);
    const last = prisma.scenarioUpdate.findMany.mock.calls.at(-1)![0];
    expect(last.where.id).toEqual({ gt: `id-${SWEEP_RUN_CAP - SWEEP_PAGE - 1}` });
  });

  // ── B3 · isolation + dead-letter ────────────────────────────────────────────

  it('B3 · one sweep failing still runs the others, then the job fails', async () => {
    privacy.purgeExpiredExports.mockRejectedValue(new Error('S3 down'));

    await expect(processor.process({}, {} as Job)).rejects.toThrow(/data-exports/);

    // the sweeps on both sides of the failing one still ran
    expect(prisma.emailVerificationToken.findMany).toHaveBeenCalled();
    expect(media.cleanupOrphans).toHaveBeenCalled();
    expect(prisma.notification.findMany).toHaveBeenCalled();
    expect(prisma.scenarioUpdate.findMany).toHaveBeenCalled();
  });

  it('B3 · every sweep succeeding resolves', async () => {
    await expect(processor.process({}, {} as Job)).resolves.toBeUndefined();
  });

  // ── F-23 B14 · events (90-day rolling window) ───────────────────────────────

  it('B14 · deletes Event rows past 90 days on the `at` index', async () => {
    prisma.event.findMany.mockResolvedValueOnce(rows(3));
    prisma.event.deleteMany.mockResolvedValueOnce({ count: 3 });

    await processor.process({}, {} as Job);

    const arg = prisma.event.findMany.mock.calls[0][0] as {
      where: { at: { lt: Date } };
      take: number;
      orderBy: { id: string };
    };
    expect(arg.take).toBe(SWEEP_PAGE);
    expect(arg.orderBy).toEqual({ id: 'asc' });
    const cutoff = arg.where.at.lt;
    expect(Date.now() - cutoff.getTime()).toBeGreaterThanOrEqual(90 * DAY - 5000);
    expect(Date.now() - cutoff.getTime()).toBeLessThanOrEqual(90 * DAY + 5000);
    expect(prisma.event.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['id-0', 'id-1', 'id-2'] } },
    });
  });

  it('B14 · keeps an 89-day-old row', async () => {
    await processor.process({}, {} as Job);

    const cutoff = (prisma.event.findMany.mock.calls[0][0] as { where: { at: { lt: Date } } }).where.at.lt;
    const eightyNineDaysOld = new Date(Date.now() - 89 * DAY);
    expect(eightyNineDaysOld.getTime()).toBeGreaterThan(cutoff.getTime());
  });

  it('B14 · the events sweep is bounded by SWEEP_RUN_CAP like every other sweep', async () => {
    prisma.event.findMany.mockImplementation(async () => rows(SWEEP_PAGE));
    prisma.event.deleteMany.mockResolvedValue({ count: SWEEP_PAGE });

    await processor.process({}, {} as Job);

    expect(prisma.event.findMany.mock.calls.length).toBe(SWEEP_RUN_CAP / SWEEP_PAGE);
  });
  // ── AD-10 · action log: ip and browser kept 12 months (GDPR 5(1)(e)), the row itself kept ──

  it('AD-11 · deletes the staff message-oversight reads past their retention, those rows only (the rest of the log stays)', async () => {
    prisma.userActionLog.findMany.mockImplementation(async ({ where }: { where: { action?: string } }) => (where.action === 'message_oversight_view' && !prisma.userActionLog.deleteMany.mock.calls.length ? rows(2) : []));
    prisma.userActionLog.deleteMany.mockResolvedValue({ count: 2 });
    await processor.process({}, {} as Job);
    const call = prisma.userActionLog.findMany.mock.calls.map((c: [{ where: { action?: string; createdAt: { lt: Date } } }]) => c[0]).find((a: { where: { action?: string } }) => a.where.action === 'message_oversight_view');
    const age = Date.now() - call.where.createdAt.lt.getTime();
    expect(age).toBeGreaterThanOrEqual(365 * DAY - 2 * DAY); // MESSAGE_OVERSIGHT_LOG_RETENTION_MONTHS = 12
    expect(age).toBeLessThanOrEqual(366 * DAY + 5000);
    expect(prisma.userActionLog.deleteMany).toHaveBeenCalledTimes(1);
    expect(prisma.userActionLog.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['id-0', 'id-1'] }, action: 'message_oversight_view' } });
  });

  it('AD-10 · nulls the ip and user agent of action-log rows older than 12 months, never deletes the rows', async () => {
    prisma.userActionLog.findMany.mockResolvedValueOnce(rows(2));
    prisma.userActionLog.updateMany.mockResolvedValueOnce({ count: 2 });
    await processor.process({}, {} as Job);
    const arg = prisma.userActionLog.findMany.mock.calls[0][0] as { where: { createdAt: { lt: Date }; OR: unknown }; take: number };
    expect(arg.where.OR).toEqual([{ ip: { not: null } }, { userAgent: { not: null } }]); // the partial index's predicate
    expect(arg.take).toBe(SWEEP_PAGE);
    const age = Date.now() - arg.where.createdAt.lt.getTime();
    expect(age).toBeGreaterThanOrEqual(365 * DAY - 2 * DAY); // 12 calendar months
    expect(age).toBeLessThanOrEqual(366 * DAY + 5000);
    expect(prisma.userActionLog.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['id-0', 'id-1'] } }, data: { ip: null, userAgent: null } });
    expect(prisma.userActionLog.deleteMany).not.toHaveBeenCalled();
  });

  // ── CS-21 · scenario-compaction (B2/A6) ─────────────────────────────────────

  const compactionJob = { name: 'scenario-compaction' } as Job;

  it('B2 · compacts documents whose oldest pending update is older than 10 minutes', async () => {
    prisma.scenarioUpdate.findMany
      .mockResolvedValueOnce([{ documentId: 'doc-1' }, { documentId: 'doc-2' }]) // the selector
      .mockResolvedValue([{ id: 'u-1', update: Y.encodeStateAsUpdate(new Y.Doc()) }]); // per-document pending

    await processor.process({}, compactionJob);

    const selector = prisma.scenarioUpdate.findMany.mock.calls[0][0] as {
      where: { createdAt: { lt: Date } };
      distinct: string[];
      take: number;
    };
    expect(selector.distinct).toEqual(['documentId']);
    expect(selector.take).toBe(SWEEP_PAGE);
    expect(Date.now() - selector.where.createdAt.lt.getTime()).toBeGreaterThanOrEqual(10 * 60_000 - 5000);
    expect(prisma.scenarioDocument.update).toHaveBeenCalledTimes(2);
    // A4 — scoped delete, never a blanket one.
    expect(prisma.scenarioUpdate.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['u-1'] } } });
    expect(prisma.scenarioUpdate.deleteMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ documentId: expect.anything() }) }),
    );
  });

  it('B2 · the compaction job does NOT run the nightly sweeps', async () => {
    prisma.scenarioUpdate.findMany.mockResolvedValue([]);

    await processor.process({}, compactionJob);

    expect(prisma.emailVerificationToken.findMany).not.toHaveBeenCalled();
    expect(privacy.purgeExpiredExports).not.toHaveBeenCalled();
    expect(media.cleanupOrphans).not.toHaveBeenCalled();
    expect(prisma.event.findMany).not.toHaveBeenCalled();
  });

  it('B2 · the nightly gc does NOT compact (F-25 sweep and CS-21 compaction are different jobs)', async () => {
    await processor.process({}, { name: 'gc' } as Job);

    expect(prisma.scenarioDocument.update).not.toHaveBeenCalled();
    expect(media.cleanupOrphans).toHaveBeenCalled();
  });

  // CS-21 (round 2, D-7) — the queue-side half of the merge guard: the job has no DTO in front of it,
  // so one corrupt stored row must not take the whole 10-minute pass down with it.
  it('B2 · one document with an unmergeable stored update is logged and the rest still compact', async () => {
    prisma.scenarioUpdate.findMany
      .mockResolvedValueOnce([{ documentId: 'doc-corrupt' }, { documentId: 'doc-ok' }])
      .mockResolvedValueOnce([{ id: 'u-bad', update: new Uint8Array([158, 139, 91, 106, 199, 186]) }])
      .mockResolvedValue([{ id: 'u-9', update: Y.encodeStateAsUpdate(new Y.Doc()) }]);
    prisma.scenarioDocument.findUnique.mockResolvedValue({ ydocState: Y.encodeStateAsUpdate(new Y.Doc()) });

    await expect(processor.process({}, compactionJob)).rejects.toThrow(/doc-corrupt/);

    expect(processor['logger'].error).toHaveBeenCalledWith(expect.stringContaining('Document invalide'));
    expect(prisma.scenarioDocument.update).toHaveBeenCalledTimes(1); // doc-ok still went through
  });

  it('B2 · one document failing to compact still compacts the rest, then the job fails', async () => {
    prisma.scenarioUpdate.findMany
      .mockResolvedValueOnce([{ documentId: 'doc-bad' }, { documentId: 'doc-ok' }])
      .mockRejectedValueOnce(new Error('deadlock'))
      .mockResolvedValue([{ id: 'u-9', update: Y.encodeStateAsUpdate(new Y.Doc()) }]);

    await expect(processor.process({}, compactionJob)).rejects.toThrow(/doc-bad/);
    expect(prisma.scenarioDocument.update).toHaveBeenCalledTimes(1); // doc-ok still went through
  });

  it('PE-6 · the contest-results sweep re-queues results published 10+ min ago and never announced, on its own job name', async () => {
    const enqueue = jest.fn();
    prisma.contest.findMany.mockResolvedValue([{ id: 'c1' }]);
    const p = new MaintenanceProcessor(prisma as never, privacy as never, media as never, { enqueue } as never, {} as never, {} as never);
    jest.spyOn(p['logger'], 'log').mockImplementation(() => undefined);
    await p.process({}, { name: 'contest-results-sweep' } as Job);
    const where = prisma.contest.findMany.mock.calls[0][0].where;
    expect(where.resultsAnnouncedAt).toBeNull();
    expect(where.resultsPublishedAt.lt.getTime()).toBeLessThan(Date.now() - 9 * 60_000);
    expect(enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest-results', { contestId: 'c1', bucket: expect.any(Number) }, { idempotencyKey: expect.stringMatching(/^contest-results-c1-\d+$/) });
    expect(prisma.notification.deleteMany).not.toHaveBeenCalled(); // the nightly gc sweeps were not run
  });

  it('AD-9 · the */10 sweep announces a contest that closed on its own, with a bucketed job id', async () => {
    const enqueue = jest.fn();
    prisma.contest.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => (where.closedAnnouncedAt === null ? [{ id: 'c9' }] : []));
    const p = new MaintenanceProcessor(prisma as never, privacy as never, media as never, { enqueue } as never, {} as never, {} as never);
    jest.spyOn(p['logger'], 'log').mockImplementation(() => undefined);
    await p.process({}, { name: 'contest-results-sweep' } as Job);
    const w = prisma.contest.findMany.mock.calls.map((c: any) => c[0].where).find((x: any) => x.closedAnnouncedAt === null);
    expect(w.publishedAt).toEqual({ not: null });
    expect(w.endsAt.lt.getTime()).toBeLessThan(Date.now() - 9 * 60_000);
    expect(enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest-closed', { contestId: 'c9', bucket: expect.any(Number) }, { idempotencyKey: expect.stringMatching(/^contest-closed-c9-\d+$/) });
  });

  it('AD-8 · the */10 sweep publishes scheduled articles that are due', async () => {
    const p = new MaintenanceProcessor(prisma as never, privacy as never, media as never, { enqueue: jest.fn() } as never, {} as never, {} as never);
    jest.spyOn(p['logger'], 'log').mockImplementation(() => undefined);
    await p.process({}, { name: 'contest-results-sweep' } as Job);
    expect(prisma.article.findMany.mock.calls[0][0].where).toMatchObject({ status: 'draft', scheduledAt: { lte: expect.any(Date) } });
  });

  it('PE-6 · the nightly gc no longer carries the results sweep (a lost enqueue must not wait a day)', async () => {
    await processor.process({}, { name: 'gc' } as Job);
    expect(prisma.contest.findMany).not.toHaveBeenCalled();
  });

  it('PE-6 · a failed earlier job (kept by BullMQ under its id) cannot block the next window: ids differ per bucket', async () => {
    // Queue double like BullMQ with removeOnFail:false: an id already in the failed set makes add() a silent no-op.
    const failed = new Set<string>();
    const accepted: string[] = [];
    const queue = { enqueue: jest.fn(async (_q: string, _n: string, _d: unknown, o: { idempotencyKey: string }) => { if (!failed.has(o.idempotencyKey)) accepted.push(o.idempotencyKey); }) };
    prisma.contest.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => (where.closedAnnouncedAt === null ? [] : [{ id: 'c1' }]));
    const p = new MaintenanceProcessor(prisma as never, privacy as never, media as never, queue as never, {} as never, {} as never);
    jest.spyOn(p['logger'], 'log').mockImplementation(() => undefined);
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000_000_000);
    await p.process({}, { name: 'contest-results-sweep' } as Job);
    failed.add(accepted[0]); // that job exhausted its attempts
    now.mockReturnValue(1_000_000_000_000 + 10 * 60_000);
    await p.process({}, { name: 'contest-results-sweep' } as Job);
    now.mockRestore();
    expect(accepted).toHaveLength(2);
    expect(accepted[1]).not.toBe(accepted[0]);
  });

  it('AD-6: the nightly gc reconciles the ban flags (re-set for banned accounts, orphans dropped)', async () => {
    const redis = { setOrThrow: jest.fn(), delOrThrow: jest.fn(), scanKeys: jest.fn().mockResolvedValue(['banned:22222222-2222-4222-8222-222222222222']) };
    prisma.account = { findMany: jest.fn(({ where }: { where: { id?: unknown } }) => Promise.resolve(where.id ? [] : [{ id: 'u9' }])), findUnique: jest.fn().mockResolvedValue({ bannedAt: null }) };
    prisma.sanction = { findMany: jest.fn().mockResolvedValue([]) };
    const p = new MaintenanceProcessor(prisma as never, privacy as never, media as never, { enqueue: jest.fn() } as never, { followerIds: jest.fn() } as never, { blockedPairIds: jest.fn() } as never, redis as never);
    jest.spyOn(p['logger'], 'log').mockImplementation(() => undefined);
    await p.process({}, { name: 'gc' } as Job);
    expect(redis.setOrThrow).toHaveBeenCalledWith('banned:u9', '1');
    expect(redis.delOrThrow).toHaveBeenCalledWith('banned:22222222-2222-4222-8222-222222222222');
  });
});
