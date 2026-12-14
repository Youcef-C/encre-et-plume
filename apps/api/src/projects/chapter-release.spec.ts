import { releaseChapter } from './chapter-release';

// Studio 5F — the delayed `chapter-release` job: flips a due scheduled chapter online, then (when the
// publisher ticked « Prévenir les abonnés ») fans a `release` notification out to every follower.
describe('releaseChapter', () => {
  const AT = new Date(Date.now() - 1000);
  let prisma: any;
  let queue: { enqueue: jest.Mock };

  beforeEach(() => {
    queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
    prisma = {
      chapter: {
        findUnique: jest.fn().mockResolvedValue({ id: 'ch-1', workId: 'work-1', status: 'scheduled', publishAt: AT }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(4),
      },
      work: { update: jest.fn().mockResolvedValue({}) },
      favorite: { findMany: jest.fn().mockResolvedValue([]) },
    };
  });

  const job = (o: Record<string, unknown> = {}) => ({ chapterId: 'ch-1', publishAt: AT.toISOString(), notifyFollowers: false, ...o });

  it('puts a due scheduled chapter online (guarded on status + date) and re-syncs the chapter count', async () => {
    await releaseChapter(prisma, queue as never, job());
    expect(prisma.chapter.updateMany).toHaveBeenCalledWith({
      where: { id: 'ch-1', status: 'scheduled', publishAt: { lte: expect.any(Date) } },
      data: { status: 'published' },
    });
    expect(prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { chapterCount: 4 } });
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('is a no-op once the chapter was rescheduled later (a stale delayed job)', async () => {
    prisma.chapter.findUnique.mockResolvedValue({ id: 'ch-1', workId: 'work-1', status: 'scheduled', publishAt: new Date(Date.now() + 60_000) });
    await releaseChapter(prisma, queue as never, job({ notifyFollowers: true }));
    expect(prisma.chapter.updateMany).not.toHaveBeenCalled();
    expect(prisma.favorite.findMany).not.toHaveBeenCalled();
  });

  it('notifies every follower, paged by id, with one idempotent fan-out job each', async () => {
    const page1 = Array.from({ length: 500 }, (_, i) => ({ id: `f-${String(i).padStart(3, '0')}`, accountId: `acc-${i}` }));
    prisma.favorite.findMany.mockResolvedValueOnce(page1).mockResolvedValueOnce([{ id: 'f-zzz', accountId: 'acc-last' }]);
    await releaseChapter(prisma, queue as never, job({ notifyFollowers: true }));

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

  it('a chapter published inline (« maintenant ») is not flipped again but its followers are told', async () => {
    prisma.chapter.findUnique.mockResolvedValue({ id: 'ch-1', workId: 'work-1', status: 'published', publishAt: AT });
    prisma.favorite.findMany.mockResolvedValue([{ id: 'f-1', accountId: 'acc-1' }]);
    await releaseChapter(prisma, queue as never, job({ notifyFollowers: true }));
    expect(prisma.chapter.updateMany).not.toHaveBeenCalled();
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
  });

  it('never notifies for a date the chapter no longer has, nor for a missing or draft chapter', async () => {
    prisma.chapter.findUnique.mockResolvedValue({ id: 'ch-1', workId: 'work-1', status: 'published', publishAt: new Date(AT.getTime() - 5000) });
    await releaseChapter(prisma, queue as never, job({ notifyFollowers: true }));
    prisma.chapter.findUnique.mockResolvedValue(null);
    await releaseChapter(prisma, queue as never, job({ notifyFollowers: true }));
    prisma.chapter.findUnique.mockResolvedValue({ id: 'ch-1', workId: 'work-1', status: 'draft', publishAt: AT });
    await releaseChapter(prisma, queue as never, job({ notifyFollowers: true }));
    expect(prisma.favorite.findMany).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });
});
