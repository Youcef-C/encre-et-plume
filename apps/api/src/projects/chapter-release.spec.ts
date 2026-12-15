import { releaseChapter, releaseDueChapters, scheduleNextRelease, unholdChapters } from './chapter-release';

// Studio 5F — the delayed `chapter-release` job: flips a due scheduled chapter online, then (when the
// publisher ticked « Prévenir les abonnés ») fans a `release` notification out to every follower.
describe('releaseChapter', () => {
  const AT = new Date(Date.now() - 1000);
  const ROW = (o: Record<string, unknown> = {}) => ({ id: 'ch-1', workId: 'work-1', status: 'scheduled', publishAt: AT, notifyFollowers: true, announceDoneAt: null, number: 1, ...o });
  let prisma: any;
  let queue: { enqueue: jest.Mock };
  let audience: { followerIds: jest.Mock; blockedPairIds: jest.Mock };

  beforeEach(() => {
    queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
    audience = { followerIds: jest.fn().mockResolvedValue({ ids: [], nextCursor: null }), blockedPairIds: jest.fn().mockResolvedValue(new Set()) };
    prisma = {
      chapter: {
        findUnique: jest.fn().mockResolvedValue(ROW()),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(4),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      project: { findFirst: jest.fn().mockResolvedValue({ id: 'p-1' }), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      work: { update: jest.fn().mockResolvedValue({}), findFirst: jest.fn().mockResolvedValue({ id: 'work-1' }) },
      favorite: { findMany: jest.fn().mockResolvedValue([]) },
      releaseFollow: { findMany: jest.fn().mockResolvedValue([]) },
      workCreator: { findMany: jest.fn().mockResolvedValue([{ workId: 'work-1', accountId: 'cr-1', retiredAt: null }]) },
      rightsAgreement: { findMany: jest.fn().mockResolvedValue([]) }, rightsConsent: { findMany: jest.fn().mockResolvedValue([]) },
      // CS-11: the gate and the flip run in one transaction behind the Project and Work locks.
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'p-1' }]),
    };
    prisma.$transaction = jest.fn((fn: (tx: unknown) => unknown) => fn(prisma));
  });

  it("CS-11: holds a shared work's due chapter while a rights-holder has not accepted; the group is told ONCE, linked to the agreement", async () => {
    prisma.workCreator.findMany.mockResolvedValue([{ workId: 'work-1', accountId: 'cr-1', retiredAt: null }, { workId: 'work-1', accountId: 'cr-2', retiredAt: null }]);
    prisma.rightsAgreement.findMany.mockResolvedValue([{ id: 'ag-1', workId: 'work-1', version: 1, clauses: {}, consents: [{ accountId: 'cr-1' }] }]);
    prisma.work.findUnique = jest.fn().mockResolvedValue({ title: 'Lames de Brume' });
    expect(await releaseChapter(prisma, queue as never, audience, job({ notifyFollowers: true }))).toBe(false);
    expect(prisma.chapter.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.chapter.updateMany).toHaveBeenCalledWith({ where: { id: 'ch-1', status: 'scheduled', rightsHeldAt: null }, data: { rightsHeldAt: expect.any(Date) } });
    expect(queue.enqueue.mock.calls.map((c: any[]) => [c[1], c[2].recipientId, c[2].refId])).toEqual([
      ['rights-hold', 'cr-1', 'ag-1'],
      ['rights-hold', 'cr-2', 'ag-1'],
    ]);
    // Already held (the guarded write matches nothing): nobody is told twice.
    queue.enqueue.mockClear();
    prisma.chapter.updateMany.mockResolvedValue({ count: 0 });
    await releaseChapter(prisma, queue as never, audience, job({ notifyFollowers: true }));
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('CS-11: the minute sweep skips held chapters and counts only real releases', async () => {
    prisma.chapter.findMany.mockResolvedValue([{ id: 'ch-1', publishAt: AT, notifyFollowers: false }]);
    prisma.workCreator.findMany.mockResolvedValue([{ workId: 'work-1', accountId: 'cr-1', retiredAt: null }, { workId: 'work-1', accountId: 'cr-2', retiredAt: null }]);
    prisma.work.findUnique = jest.fn().mockResolvedValue({ title: 'T' });
    expect(await releaseDueChapters(prisma, queue as never, audience)).toBe(0); // held, not released
    expect(JSON.stringify(prisma.chapter.findMany.mock.calls[0][0].where)).toContain('"rightsHeldAt":null');
  });

  it('CS-11: unholdChapters lifts the hold of chapters whose agreement is now complete', async () => {
    prisma.chapter.findMany.mockResolvedValue([{ id: 'ch-1', workId: 'work-1' }, { id: 'ch-2', workId: 'work-2' }]);
    prisma.workCreator.findMany.mockResolvedValue([
      { workId: 'work-1', accountId: 'cr-1', retiredAt: null },
      { workId: 'work-2', accountId: 'cr-1', retiredAt: null }, { workId: 'work-2', accountId: 'cr-2', retiredAt: null },
    ]);
    expect(await unholdChapters(prisma)).toEqual({ lifted: 1, cursor: null }); // reached the end: the next run starts over
    expect(prisma.chapter.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['ch-1'] }, rightsHeldAt: { not: null } }, data: { rightsHeldAt: null } });
  });

  it('CS-11: unholdChapters resumes after the last id seen and stops at its bound, so pending ones never starve the rest', async () => {
    const page = (from: number) => Array.from({ length: 200 }, (_, i) => ({ id: `ch-${String(from + i).padStart(4, '0')}`, workId: 'work-2' }));
    prisma.chapter.findMany.mockResolvedValueOnce(page(0)).mockResolvedValueOnce(page(200));
    prisma.workCreator.findMany.mockResolvedValue([{ workId: 'work-2', accountId: 'cr-1', retiredAt: null }, { workId: 'work-2', accountId: 'cr-2', retiredAt: null }]);
    expect(await unholdChapters(prisma, 'ch-x', 2)).toEqual({ lifted: 0, cursor: 'ch-0399' });
    expect(prisma.chapter.findMany.mock.calls[0][0].where).toEqual({ status: 'scheduled', rightsHeldAt: { not: null }, id: { gt: 'ch-x' } });
    expect(prisma.chapter.findMany.mock.calls[1][0].where.id).toEqual({ gt: 'ch-0199' });
  });

  it('CS-11: the rights gate and the flip share one transaction behind the Project then Work locks (shared)', async () => {
    await releaseChapter(prisma, queue as never, audience, job());
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const locks = prisma.$queryRaw.mock.calls.map((c: any[]) => (c[0] as string[]).join('?'));
    expect(locks[0]).toContain('FROM "Project"');
    expect(locks[0]).toContain('FOR SHARE');
    expect(locks[1]).toContain('FROM "Work"');
    expect(locks[1]).toContain('FOR SHARE');
  });

  const job = (o: Record<string, unknown> = {}) => ({ chapterId: 'ch-1', publishAt: AT.toISOString(), notifyFollowers: false, ...o });

  it('puts a due scheduled chapter online (guarded on status + date) and re-syncs the chapter count', async () => {
    await releaseChapter(prisma, queue as never, audience, job());
    expect(prisma.chapter.updateMany).toHaveBeenCalledWith({
      where: { id: 'ch-1', status: 'scheduled', publishAt: { lte: expect.any(Date) } },
      data: { status: 'published', rightsHeldAt: null, onlineAt: expect.any(Date) }, // PUB-1: the real go-live
    });
    expect(prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { chapterCount: 4 } });
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('AD-4: a moderation-hidden work still flips online but is not announced nor auto-scheduled', async () => {
    prisma.work.findFirst.mockResolvedValue(null);
    await releaseChapter(prisma, queue as never, audience, job({ notifyFollowers: true }));
    expect(prisma.work.findFirst).toHaveBeenCalledWith({ where: { id: 'work-1', publishedAt: { not: null }, moderationStatus: 'visible' }, select: { id: true } });
    // The flip and the first-publication marker only: no announce claim.
    expect(prisma.chapter.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.chapter.updateMany).toHaveBeenLastCalledWith({ where: { id: 'ch-1', firstPublishedAt: null }, data: { firstPublishedAt: expect.any(Date) } });
    expect(prisma.favorite.findMany).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('is a no-op once the chapter was rescheduled later (a stale delayed job)', async () => {
    prisma.chapter.findUnique.mockResolvedValue(ROW({ status: 'scheduled', publishAt: new Date(Date.now() + 60_000) }));
    await releaseChapter(prisma, queue as never, audience, job({ notifyFollowers: true }));
    expect(prisma.chapter.updateMany).not.toHaveBeenCalled();
    expect(prisma.favorite.findMany).not.toHaveBeenCalled();
  });

  it('notifies every follower, paged by id, with one idempotent fan-out job each', async () => {
    const page1 = Array.from({ length: 500 }, (_, i) => ({ id: `f-${String(i).padStart(3, '0')}`, accountId: `acc-${i}` }));
    prisma.favorite.findMany.mockResolvedValueOnce(page1).mockResolvedValueOnce([{ id: 'f-zzz', accountId: 'acc-last' }]);
    await releaseChapter(prisma, queue as never, audience, job({ notifyFollowers: true }));

    expect(prisma.favorite.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.favorite.findMany.mock.calls[1][0]).toMatchObject({ where: { workId: 'work-1' }, cursor: { id: 'f-499' }, skip: 1 });
    expect(queue.enqueue).toHaveBeenCalledTimes(501);
    expect(queue.enqueue).toHaveBeenLastCalledWith(
      'notifications-fanout',
      'release',
      { recipientId: 'acc-last', type: 'release', refId: 'ch-1' },
      { idempotencyKey: 'release-ch-1-acc-last' },
    );
  });

  it('DR-15: release followers are told once (deduped vs favorites, creators and blocked pairs)', async () => {
    prisma.chapter.findUnique.mockResolvedValue(ROW({ status: 'published' }));
    prisma.favorite.findMany.mockResolvedValue([{ id: 'f-1', accountId: 'both' }]);
    prisma.releaseFollow.findMany.mockResolvedValue([{ id: 'r-1', accountId: 'both' }, { id: 'r-2', accountId: 'rf-only' }, { id: 'r-3', accountId: 'cr-1' }, { id: 'r-4', accountId: 'blocked' }]);
    audience.blockedPairIds.mockResolvedValue(new Set(['blocked']));
    await releaseChapter(prisma, queue as never, audience, job());
    expect(queue.enqueue.mock.calls.map((c) => c[2].recipientId).sort()).toEqual(['both', 'rf-only']);
    expect(prisma.releaseFollow.findMany.mock.calls[0][0].where).toEqual({ workId: 'work-1', account: { deletedAt: null } });
  });

  it('also tells the creators followers, once each: no duplicate with favorites, no blocked pair, no creator, no soft-deleted account', async () => {
    prisma.chapter.findUnique.mockResolvedValue(ROW({ status: 'published' }));
    prisma.workCreator.findMany.mockResolvedValue([{ accountId: 'cr-1' }, { accountId: 'cr-2' }]);
    prisma.favorite.findMany.mockResolvedValue([{ id: 'f-1', accountId: 'both' }, { id: 'f-2', accountId: 'fav-only' }]);
    audience.blockedPairIds.mockImplementation(async (id: string) => (id === 'cr-1' ? new Set(['blocked']) : new Set()));
    audience.followerIds.mockImplementation(async (id: string, cursor?: string) =>
      id === 'cr-1'
        ? cursor ? { ids: ['page2'], nextCursor: null } : { ids: ['both', 'blocked', 'cr-2', 'fol-1'], nextCursor: 'k1' }
        : { ids: ['fol-1', 'fol-2'], nextCursor: null },
    );
    await releaseChapter(prisma, queue as never, audience, job());
    const sent = queue.enqueue.mock.calls.map((c) => c[2].recipientId);
    expect(sent.sort()).toEqual(['both', 'fav-only', 'fol-1', 'fol-2', 'page2']);
    expect(prisma.favorite.findMany.mock.calls[0][0].where).toEqual({ workId: 'work-1', account: { deletedAt: null } });
    expect(audience.followerIds).toHaveBeenCalledWith('cr-1', 'k1', 500);
  });

  it('a chapter published inline (« maintenant ») is not flipped again but its followers are told', async () => {
    prisma.chapter.findUnique.mockResolvedValue(ROW({ status: 'published', publishAt: AT }));
    prisma.favorite.findMany.mockResolvedValue([{ id: 'f-1', accountId: 'acc-1' }]);
    await releaseChapter(prisma, queue as never, audience, job({ notifyFollowers: true }));
    expect(prisma.chapter.updateMany).toHaveBeenCalledTimes(2); // claim + completion, no flip
    expect(prisma.chapter.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 'ch-1', announceDoneAt: null }, data: { announcedAt: expect.any(Date) } });
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
  });

  it('never notifies for a missing or draft chapter, nor for one that does not ask for it', async () => {
    prisma.chapter.findUnique.mockResolvedValue(ROW({ status: 'published', notifyFollowers: false }));
    await releaseChapter(prisma, queue as never, audience, job({ notifyFollowers: true }));
    prisma.chapter.findUnique.mockResolvedValue(null);
    await releaseChapter(prisma, queue as never, audience, job({ notifyFollowers: true }));
    prisma.chapter.findUnique.mockResolvedValue(ROW({ status: 'draft', publishAt: AT }));
    await releaseChapter(prisma, queue as never, audience, job({ notifyFollowers: true }));
    expect(prisma.favorite.findMany).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('never publishes for a soft-deleted project (chapter stays scheduled)', async () => {
    prisma.project.findFirst.mockResolvedValue(null);
    await releaseChapter(prisma, queue as never, audience, job({ notifyFollowers: true }));
    expect(prisma.chapter.updateMany).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('announces exactly once: a second run finds the claim taken and stays silent', async () => {
    prisma.chapter.findUnique.mockResolvedValue(ROW({ status: 'published', announceDoneAt: new Date() }));
    await releaseChapter(prisma, queue as never, audience, job({ notifyFollowers: true }));
    prisma.chapter.findUnique.mockResolvedValue(ROW({ status: 'published' }));
    prisma.chapter.updateMany.mockResolvedValue({ count: 0 }); // a concurrent instance won the claim
    await releaseChapter(prisma, queue as never, audience, job({ notifyFollowers: true }));
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('crash after the flip: a failed fan-out releases the claim and rethrows, so the retry or sweep re-announces', async () => {
    prisma.favorite.findMany.mockResolvedValue([{ id: 'f-1', accountId: 'acc-1' }]);
    queue.enqueue.mockRejectedValueOnce(new Error('redis down'));
    await expect(releaseChapter(prisma, queue as never, audience, job())).rejects.toThrow('redis down');
    expect(prisma.chapter.updateMany).toHaveBeenLastCalledWith({ where: { id: 'ch-1', announceDoneAt: null }, data: { announcedAt: null } });
    // the retry (chapter now published, claim released) announces
    prisma.chapter.findUnique.mockResolvedValue(ROW({ status: 'published' }));
    await releaseChapter(prisma, queue as never, audience, job());
    expect(queue.enqueue).toHaveBeenCalledTimes(2);
  });

  it('a failed completion write does not clear the claim (no re-announce on retry)', async () => {
    prisma.chapter.findUnique.mockResolvedValue(ROW({ status: 'published' }));
    prisma.chapter.updateMany.mockResolvedValueOnce({ count: 1 }).mockRejectedValueOnce(new Error('db blip'));
    await expect(releaseChapter(prisma, queue as never, audience, job())).rejects.toThrow('db blip');
    expect(prisma.chapter.updateMany).toHaveBeenCalledTimes(2); // claim + failed completion, no claim release
  });

  it('sweep also picks recently published chapters whose announce was never claimed', async () => {
    await releaseDueChapters(prisma, queue as never, audience);
    expect(JSON.stringify(prisma.chapter.findMany.mock.calls[0][0].where)).toContain('"announceDoneAt":null');
  });

  it('a claim older than 10 minutes that never completed can be retaken (crash mid fan-out); a fresh one cannot', async () => {
    await releaseChapter(prisma, queue as never, audience, job());
    const claim = prisma.chapter.updateMany.mock.calls[2][0]; // [0] is the flip, [1] the first-publication marker
    expect(claim.where.OR).toEqual([{ announcedAt: null }, { announcedAt: { lt: expect.any(Date) } }]);
    const cutoff = claim.where.OR[1].announcedAt.lt as Date;
    expect(Date.now() - cutoff.getTime()).toBeGreaterThanOrEqual(10 * 60 * 1000 - 1000);
    // completion is recorded after the fan-out
    expect(prisma.chapter.updateMany).toHaveBeenLastCalledWith({ where: { id: 'ch-1' }, data: { announceDoneAt: expect.any(Date) } });
  });

  it('a failing next-slot scheduling never blocks the announce', async () => {
    prisma.project.findFirst.mockResolvedValueOnce({ id: 'p-1' }).mockRejectedValueOnce(new Error('db blip'));
    prisma.favorite.findMany.mockResolvedValue([{ id: 'f-1', accountId: 'acc-1' }]);
    await releaseChapter(prisma, queue as never, audience, job());
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
  });

  it('the next release never goes to an archived or deleted project (same conditions as the manual publish)', async () => {
    prisma.project.findFirst.mockResolvedValue(null);
    await scheduleNextRelease(prisma, queue as never, 'work-1', new Date());
    expect(prisma.project.findFirst.mock.calls[0][0].where).toMatchObject({ workId: 'work-1', deletedAt: null, archivedAt: null });
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  describe('scheduleNextRelease (rhythm)', () => {
    const slotBase = new Date();
    beforeEach(() => {
      prisma.$transaction = jest.fn();
      prisma.project.findFirst.mockResolvedValue({ id: 'p-1', ownerId: 'owner', rhythm: 'Un chapitre par semaine', work: { creators: [{ accountId: 'lead' }] } });
      prisma.chapter.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'ch-2', workId: 'work-1', number: 2, coverImage: null, resume: null });
      prisma.page = { findMany: jest.fn().mockResolvedValue([]) };
      prisma.media = { findMany: jest.fn().mockResolvedValue([]) };
    });

    it('a next chapter that fails the gate is NOT published: leaders are told the slot', async () => {
      await scheduleNextRelease(prisma, queue as never, 'work-1', slotBase);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      const calls = queue.enqueue.mock.calls;
      expect(calls.map((c: any[]) => c[2].recipientId).sort()).toEqual(['lead', 'owner']);
      expect(calls[0][2]).toMatchObject({ type: 'project_activity', message: expect.stringContaining('pas prêt') });
      expect(calls.some((c: any[]) => c[1] === 'chapter-release')).toBe(false);
    });

    it('does nothing without a regular rhythm', async () => {
      prisma.project.findFirst.mockResolvedValue({ id: 'p-1', ownerId: 'owner', rhythm: 'Irrégulier', work: { creators: [] } });
      await scheduleNextRelease(prisma, queue as never, 'work-1', slotBase);
      expect(queue.enqueue).not.toHaveBeenCalled();
    });
  });

  it('records the next scheduled release on the project after a flip', async () => {
    const next = new Date(Date.now() + 86_400_000);
    prisma.chapter.findFirst.mockResolvedValue({ publishAt: next });
    await releaseChapter(prisma, queue as never, audience, job());
    expect(prisma.project.updateMany).toHaveBeenCalledWith({ where: { workId: 'work-1' }, data: { nextReleaseAt: next } });
  });

  it('sweep releases due scheduled chapters of live projects, with their stored announce flag', async () => {
    prisma.chapter.findMany.mockResolvedValue([{ id: 'ch-1', publishAt: AT, notifyFollowers: true }]);
    prisma.favorite.findMany.mockResolvedValue([{ id: 'f-1', accountId: 'acc-1' }]);
    expect(await releaseDueChapters(prisma, queue as never, audience)).toBe(1);
    expect(prisma.chapter.findMany.mock.calls[0][0].where).toMatchObject({ work: { project: { deletedAt: null } } });
    expect(prisma.chapter.updateMany).toHaveBeenCalled();
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
  });

  it('CS-11: the sweep pages to the end, so a full page of held chapters never starves the ones behind it', async () => {
    const full = Array.from({ length: 200 }, (_, i) => ({ id: `ch-${String(i).padStart(3, '0')}`, publishAt: AT, notifyFollowers: false }));
    prisma.chapter.findMany.mockResolvedValueOnce(full).mockResolvedValueOnce([{ id: 'ch-late', publishAt: AT, notifyFollowers: false }]);
    expect(await releaseDueChapters(prisma, queue as never, audience)).toBe(201);
    expect(prisma.chapter.findMany.mock.calls[1][0]).toMatchObject({ cursor: { id: 'ch-199' }, skip: 1 });
  });
});
