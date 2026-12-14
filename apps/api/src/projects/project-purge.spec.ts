import { Logger } from '@nestjs/common';
import { PROJECT_DELETION_GRACE_DAYS } from '@encre-et-plume/shared';
import { purgeDeletedProjects } from './project-purge';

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
