import { BadRequestException, Logger } from '@nestjs/common';
import { PROJECT_DELETION_GRACE_DAYS } from '@encre-et-plume/shared';
import { SWEEP_PAGE } from '../maintenance/sweep';
import { deleteSoleProjects, purgeDeletedProjects } from './project-purge';

const DAY = 24 * 60 * 60 * 1000;

describe('purgeDeletedProjects (CS-16)', () => {
  let prisma: any;
  let media: { deleteMediaById: jest.Mock };
  const now = new Date('2027-02-01T03:00:00Z');

  beforeEach(() => {
    prisma = {
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: 'p1', workId: 'w1' }]),
        findFirst: jest.fn().mockResolvedValue({ id: 'p1' }),
        delete: jest.fn().mockResolvedValue({}),
      },
      asset: { findMany: jest.fn().mockResolvedValue([{ mediaId: 'm1', versions: [{ mediaId: 'm1' }, { mediaId: 'm2' }] }]) },
      media: { findMany: jest.fn().mockResolvedValue([{ id: 'm1', bucketKey: 'asset/a/m1' , variants: null }, { id: 'm2', bucketKey: 'asset/a/m2', variants: null }]) },
      planche: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      invitation: { deleteMany: jest.fn().mockResolvedValue({}) },
      projectCall: { deleteMany: jest.fn().mockResolvedValue({}) },
      page: { deleteMany: jest.fn().mockResolvedValue({}) },
      work: { delete: jest.fn(), deleteMany: jest.fn(), findUnique: jest.fn().mockResolvedValue({ publishedAt: null, chapters: [] }) },
      groupEvent: { deleteMany: jest.fn() },
      workCreator: { deleteMany: jest.fn() },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    media = { deleteMediaById: jest.fn().mockResolvedValue(undefined) };
  });

  it('only scans projects past the grace window', async () => {
    await purgeDeletedProjects(prisma, media as never, now);
    const where = prisma.project.findMany.mock.calls[0][0].where;
    expect(where.deletedAt.lt.getTime()).toBe(now.getTime() - PROJECT_DELETION_GRACE_DAYS * DAY);
  });

  it('deletes the project own data, then its blobs through MediaService', async () => {
    expect(await purgeDeletedProjects(prisma, media as never, now)).toBe(1);
    expect(prisma.invitation.deleteMany).toHaveBeenCalledWith({ where: { projectId: 'p1' } });
    expect(prisma.projectCall.deleteMany).toHaveBeenCalledWith({ where: { projectId: 'p1' } });
    expect(prisma.page.deleteMany).toHaveBeenCalledWith({ where: { projectId: 'p1' } });
    expect(prisma.project.delete).toHaveBeenCalledWith({ where: { id: 'p1' } });
    expect(media.deleteMediaById.mock.calls.map((c) => c[0]).sort()).toEqual(['m1', 'm2']);
  });

  it('a file an article shows (cover or inline image) is never deleted', async () => {
    prisma.$queryRaw.mockResolvedValue([{ k: 'asset/a/m2' }]);
    await purgeDeletedProjects(prisma, media as never, now);
    expect(media.deleteMediaById.mock.calls.map((c) => c[0])).toEqual(['m1']);
  });

  it('never touches the Work: credits and earnings survive a purge', async () => {
    await purgeDeletedProjects(prisma, media as never, now);
    expect(prisma.work.delete).not.toHaveBeenCalled();
    expect(prisma.work.deleteMany).not.toHaveBeenCalled();
    expect(prisma.workCreator.deleteMany).not.toHaveBeenCalled();
  });

  it('keeps the append-only group history: no GroupEvent is ever deleted (SetNull + workId keep it readable)', async () => {
    await purgeDeletedProjects(prisma, media as never, now);
    expect(prisma.groupEvent.deleteMany).not.toHaveBeenCalled();
  });

  it('re-checks that the work is still offline inside the transaction, and skips the project if not', async () => {
    prisma.work.findUnique.mockResolvedValue({ publishedAt: new Date(), chapters: [] });
    expect(await purgeDeletedProjects(prisma, media as never, now)).toBe(0);
    expect(prisma.project.delete).not.toHaveBeenCalled();
    expect(media.deleteMediaById).not.toHaveBeenCalled();
    prisma.work.findUnique.mockResolvedValue({ publishedAt: null, chapters: [{ id: 'ch-1' }] });
    expect(await purgeDeletedProjects(prisma, media as never, now)).toBe(0);
  });

  it('keeps a blob a reader planche still shows', async () => {
    prisma.planche.findMany.mockResolvedValue([{ image: 'asset/a/m1' }]);
    await purgeDeletedProjects(prisma, media as never, now);
    expect(media.deleteMediaById.mock.calls.map((c) => c[0])).toEqual(['m2']);
  });

  it('skips a project restored between the scan and the transaction', async () => {
    prisma.project.findFirst.mockResolvedValue(null);
    expect(await purgeDeletedProjects(prisma, media as never, now)).toBe(0);
    expect(prisma.project.delete).not.toHaveBeenCalled();
    expect(media.deleteMediaById).not.toHaveBeenCalled();
  });

  it('a blob failure never undoes the purge, and is logged', async () => {
    const spy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    media.deleteMediaById.mockRejectedValue(new Error('s3 down'));
    await expect(purgeDeletedProjects(prisma, media as never, now)).resolves.toBe(1);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('m1'));
    spy.mockRestore();
  });
});

describe('deleteSoleProjects (F-14 erasure, through the CS-16 path)', () => {
  let prisma: any;
  let media: { deleteMediaById: jest.Mock };
  let deletion: { remove: jest.Mock };

  beforeEach(() => {
    prisma = {
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: 'p1', slug: 'brume', title: 'Brume', workId: 'w1' }]),
        findFirst: jest.fn().mockResolvedValue({ id: 'p1' }),
        delete: jest.fn().mockResolvedValue({}),
      },
      earning: { findMany: jest.fn().mockResolvedValue([]) },
      asset: { findMany: jest.fn().mockResolvedValue([{ mediaId: 'm1', versions: [{ mediaId: 'm1' }] }]) },
      media: { findMany: jest.fn().mockResolvedValue([{ id: 'm1', bucketKey: 'asset/a/m1', variants: null }]) },
      planche: { findMany: jest.fn().mockResolvedValue([{ image: 'asset/a/m1' }]), deleteMany: jest.fn().mockResolvedValue({}) },
      invitation: { deleteMany: jest.fn().mockResolvedValue({}) },
      projectCall: { deleteMany: jest.fn().mockResolvedValue({}) },
      page: { deleteMany: jest.fn().mockResolvedValue({}) },
      work: {
        findUnique: jest.fn().mockResolvedValue({ publishedAt: null, chapters: [] }), // purgeOne's online check
        findMany: jest.fn().mockResolvedValue([{ id: 'w1', coverImage: null, chapters: [{ status: 'draft', announcedAt: null, coverImage: null }] }]),
        delete: jest.fn().mockResolvedValue({}),
      },
      groupEvent: { deleteMany: jest.fn().mockResolvedValue({}) },
      readingProgress: { count: jest.fn().mockResolvedValue(0) },
      chapter: { deleteMany: jest.fn().mockResolvedValue({}) },
      workCreator: { deleteMany: jest.fn().mockResolvedValue({}) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'shown' }]),
      conversation: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
      $transaction: jest.fn((arg: unknown) => (typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[]))),
    };
    prisma.planche.findMany.mockResolvedValueOnce([]); // purgeOne: nothing shown yet; then the Work's planches
    media = { deleteMediaById: jest.fn().mockResolvedValue(undefined) };
    deletion = { remove: jest.fn().mockResolvedValue({ deletedAt: '', purgeAt: '' }) };
  });

  it('only the projects it owns where nobody else holds a credit, retired ones included (CS-10: others keep theirs)', async () => {
    await deleteSoleProjects(prisma, media as never, deletion as never, 'acc');
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: { ownerId: 'acc', slug: { not: null }, work: { creators: { every: { accountId: 'acc' } } } },
      select: { id: true, slug: true, title: true, workId: true },
    });
  });

  it('goes through ProjectDeletionService.remove (stamp, group history), then purges at once with its private files', async () => {
    expect(await deleteSoleProjects(prisma, media as never, deletion as never, 'acc')).toBe(1);
    // the exact title, and never the readers acknowledgement: an erasure does not take chapters away from readers
    expect(deletion.remove).toHaveBeenCalledWith('acc', 'brume', { title: 'Brume' });
    expect(prisma.project.delete).toHaveBeenCalledWith({ where: { id: 'p1' } });
    expect(media.deleteMediaById).toHaveBeenCalledWith('m1');
    // the purge's own window check is satisfied by the fresh stamp: nobody is left to restore it
    expect(prisma.project.findFirst.mock.calls[0][0].where.deletedAt.lt.getTime()).toBeGreaterThan(Date.now() - 1000);
  });

  it('CS-8: its project chat goes with it when it is alone in it (the chat is not part of the CS-16 purge)', async () => {
    await deleteSoleProjects(prisma, media as never, deletion as never, 'acc');
    expect(prisma.conversation.deleteMany).toHaveBeenCalledWith({ where: { projectId: 'p1', participants: { every: { accountId: 'acc' } } } });
  });

  it('a project that earned anything stays (money is the record of what happened)', async () => {
    prisma.earning.findMany.mockResolvedValue([{ scopeId: 'w1' }]);
    expect(await deleteSoleProjects(prisma, media as never, deletion as never, 'acc')).toBe(0);
    expect(prisma.earning.findMany).toHaveBeenCalledWith({ where: { scope: 'project', scopeId: { in: ['w1'] } }, select: { scopeId: true } });
    expect(deletion.remove).not.toHaveBeenCalled();
    expect(prisma.project.delete).not.toHaveBeenCalled();
  });

  it('a project with a published or scheduled chapter (remove 400s: not acknowledged) stays, never purged', async () => {
    deletion.remove.mockRejectedValue(new BadRequestException('Confirmez que le lectorat n’aura plus accès aux chapitres en ligne et programmés.'));
    expect(await deleteSoleProjects(prisma, media as never, deletion as never, 'acc')).toBe(0);
    expect(prisma.project.delete).not.toHaveBeenCalled();
    expect(prisma.conversation.deleteMany).not.toHaveBeenCalled();
    expect(media.deleteMediaById).not.toHaveBeenCalled();
  });

  it('any other failure propagates, so the erasure job retries', async () => {
    deletion.remove.mockRejectedValue(new Error('db down'));
    await expect(deleteSoleProjects(prisma, media as never, deletion as never, 'acc')).rejects.toThrow('db down');
  });

  it('no candidate, no query for earnings', async () => {
    prisma.project.findMany.mockResolvedValue([]);
    prisma.work.findMany.mockResolvedValue([]);
    expect(await deleteSoleProjects(prisma, media as never, deletion as never, 'acc')).toBe(0);
    expect(prisma.earning.findMany).not.toHaveBeenCalled();
  });

  describe('the never-published Work it leaves behind (ruling 2026-12-15)', () => {
    it('deletes the draft chapters, planches, the erased person\'s files they show, then the Work with its credit', async () => {
      await deleteSoleProjects(prisma, media as never, deletion as never, 'acc');
      expect(prisma.planche.deleteMany).toHaveBeenCalledWith({ where: { workId: 'w1' } });
      expect(prisma.chapter.deleteMany).toHaveBeenCalledWith({ where: { workId: 'w1' } });
      expect(prisma.workCreator.deleteMany).toHaveBeenCalledWith({ where: { workId: 'w1' } });
      expect(prisma.work.delete).toHaveBeenCalledWith({ where: { id: 'w1' } });
      expect(media.deleteMediaById).toHaveBeenCalledWith('shown');
      expect(media.deleteMediaById).toHaveBeenCalledWith('m1');
    });

    it('the history of the deleted Work goes in the same transaction as the Work and its credit', async () => {
      await deleteSoleProjects(prisma, media as never, deletion as never, 'acc');
      expect(prisma.groupEvent.deleteMany).toHaveBeenCalledWith({ where: { workId: 'w1' } });
    });

    it('candidates are the erased person\'s own never-published Works with no project left (retry-safe)', async () => {
      prisma.project.findMany.mockResolvedValue([]); // a crash after the hard delete: no project to start from
      await deleteSoleProjects(prisma, media as never, deletion as never, 'acc');
      expect(prisma.work.findMany.mock.calls[0][0].where).toEqual({ publishedAt: null, project: null, creators: { some: { accountId: 'acc' }, every: { accountId: 'acc' } } });
      expect(prisma.work.delete).toHaveBeenCalledWith({ where: { id: 'w1' } });
    });

    it.each([
      ['a published chapter', [{ id: 'w1', coverImage: null, chapters: [{ status: 'published', announcedAt: null, coverImage: null }] }]],
      ['an announced chapter', [{ id: 'w1', coverImage: null, chapters: [{ status: 'draft', announcedAt: new Date(), coverImage: null }] }]],
      // PUB-1: unpublished since (the Work lost its publishedAt), but it was public once.
      ['a chapter that was once online', [{ id: 'w1', coverImage: null, chapters: [{ status: 'draft', announcedAt: null, firstPublishedAt: new Date('2026-11-01'), coverImage: null }] }]],
    ])('never touches a Work with %s', async (_n, rows) => {
      prisma.work.findMany.mockResolvedValue(rows);
      await deleteSoleProjects(prisma, media as never, deletion as never, 'acc');
      expect(prisma.chapter.deleteMany).not.toHaveBeenCalled();
      expect(prisma.work.delete).not.toHaveBeenCalled();
    });

    it('a Work that earned stays', async () => {
      prisma.earning.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ scopeId: 'w1' }]);
      await deleteSoleProjects(prisma, media as never, deletion as never, 'acc');
      expect(prisma.work.delete).not.toHaveBeenCalled();
    });

    it('reader progress means it was read: left alone', async () => {
      prisma.readingProgress.count.mockResolvedValue(1);
      await deleteSoleProjects(prisma, media as never, deletion as never, 'acc');
      expect(prisma.chapter.deleteMany).not.toHaveBeenCalled();
    });

    it('a kept Work (FK refusal) still shows its own cover: that file is not deleted', async () => {
      prisma.work.findMany.mockResolvedValue([{ id: 'w1', coverImage: 'cover/own', chapters: [{ status: 'draft', announcedAt: null, coverImage: null }] }]);
      prisma.$queryRaw.mockResolvedValue([{ id: 'cover', bucketKey: 'cover/own', web: null, orig: null }, { id: 'shown', bucketKey: 'asset/x', web: null, orig: null }]);
      prisma.work.delete.mockRejectedValue({ code: 'P2003' });
      await deleteSoleProjects(prisma, media as never, deletion as never, 'acc');
      expect(media.deleteMediaById).not.toHaveBeenCalledWith('cover');
      expect(media.deleteMediaById).toHaveBeenCalledWith('shown');
    });

    it('pages through every candidate in the same run, skipping ineligible ones', async () => {
      const online = Array.from({ length: SWEEP_PAGE }, (_, i) => ({ id: `a${i}`, coverImage: null, chapters: [{ status: 'published', announcedAt: null, coverImage: null }] }));
      prisma.work.findMany
        .mockResolvedValueOnce(online)
        .mockResolvedValueOnce([{ id: 'w2', coverImage: null, chapters: [{ status: 'draft', announcedAt: null, coverImage: null }] }]);
      await deleteSoleProjects(prisma, media as never, deletion as never, 'acc');
      expect(prisma.work.findMany.mock.calls[1][0].where.id).toEqual({ gt: `a${SWEEP_PAGE - 1}` });
      expect(prisma.work.delete).toHaveBeenCalledTimes(1);
      expect(prisma.work.delete).toHaveBeenCalledWith({ where: { id: 'w2' } });
    });

    it('a Work something else references stays (FK refusal), its drafts still go', async () => {
      prisma.work.delete.mockRejectedValue({ code: 'P2003' });
      await expect(deleteSoleProjects(prisma, media as never, deletion as never, 'acc')).resolves.toBe(1);
      expect(prisma.chapter.deleteMany).toHaveBeenCalled();
    });
  });
});
