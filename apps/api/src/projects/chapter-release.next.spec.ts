import { scheduleNextRelease } from './chapter-release';
import { commitChapterPublish } from './chapter-publish';

jest.mock('./chapter-publish');

// CS-9: the rhythm schedules the next chapter ONLY when it passes the publish gate (commitChapterPublish).
describe('scheduleNextRelease, gate passed', () => {
  it('schedules the next draft at from + rhythm with the usual idempotent delayed job', async () => {
    const from = new Date();
    const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const prisma: any = {
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: 'p', ownerId: 'o', rhythm: 'Un chapitre par semaine', work: { creators: [] } }),
        updateMany: jest.fn(),
      },
      chapter: {
        findFirst: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'ch-2', workId: 'w', number: 2 }).mockResolvedValue(null),
      },
    };
    (commitChapterPublish as jest.Mock).mockResolvedValue({ planches: 3 });
    await scheduleNextRelease(prisma, queue as never, 'w', from);
    const slot = from.getTime() + 7 * 86_400_000;
    expect(commitChapterPublish).toHaveBeenCalledWith(prisma, expect.objectContaining({ id: 'ch-2' }), expect.anything(), new Date(slot), expect.any(Date), false);
    expect(queue.enqueue).toHaveBeenCalledWith(
      'maintenance',
      'chapter-release',
      { chapterId: 'ch-2', publishAt: new Date(slot).toISOString(), notifyFollowers: true },
      expect.objectContaining({ idempotencyKey: `chapter-release-ch-2-${slot}` }),
    );
  });
});
