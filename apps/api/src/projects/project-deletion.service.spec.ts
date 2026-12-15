import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PROJECT_DELETION_GRACE_DAYS } from '@encre-et-plume/shared';
import { ProjectDeletionService } from './project-deletion.service';

/**
 * CS-16 soft delete. Mocked Prisma: the rules under test are the leader-only gate, the published
 * block, idempotence, the grace window, and that every consequential step lands in the group history
 * and reaches the collaborators (nothing silent, nothing unilateral behind their backs).
 */
const DAY = 24 * 60 * 60 * 1000;

const creator = (accountId: string, groupRole: string) => ({ accountId, groupRole, permissions: ['ecriture'] });

const project = (o: Record<string, unknown> = {}) => ({
  id: 'proj-1',
  slug: 'lames-de-brume',
  title: 'Lames de brume',
  ownerId: 'acc-lead',
  workId: 'work-1',
  deletedAt: null,
  archivedPublishedAt: null,
  work: {
    id: 'work-1',
    publishedAt: null,
    creators: [creator('acc-lead', 'leader'), creator('acc-co', 'coleader'), creator('acc-yuki', 'member')],
    chapters: [],
  },
  ...o,
});

describe('ProjectDeletionService (CS-16)', () => {
  let service: ProjectDeletionService;
  let prisma: any;
  let notifications: { create: jest.Mock };

  const load = (p: unknown) => prisma.project.findUnique.mockResolvedValue(p);

  beforeEach(() => {
    prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue(project()),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      // what the delete transaction re-reads AFTER the conditional update
      work: { findUnique: jest.fn().mockResolvedValue({ publishedAt: null, chapters: [] }) },
      projectCall: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      groupEvent: { create: jest.fn().mockResolvedValue({}) },
      account: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Aya Tanaka' }) },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    notifications = { create: jest.fn().mockResolvedValue(null) };
    service = new ProjectDeletionService(prisma, notifications as never);
  });

  describe('remove', () => {
    it('lets the owner soft-delete: stamps deletedAt, records history, closes calls, returns the purge date', async () => {
      const res = await service.remove('acc-lead', 'lames-de-brume');
      expect(prisma.project.updateMany).toHaveBeenCalledWith({
        where: { id: 'proj-1', deletedAt: null },
        data: { deletedAt: expect.any(Date), deletedById: 'acc-lead' },
      });
      expect(prisma.projectCall.updateMany).toHaveBeenCalledWith({
        where: { projectId: 'proj-1', status: 'open' },
        data: { status: 'closed', closedReason: 'manual' },
      });
      expect(prisma.groupEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ projectId: 'proj-1', workId: 'work-1', actorId: 'acc-lead', kind: 'project_deleted' }),
      });
      const del = new Date(res.deletedAt as string).getTime();
      expect(new Date(res.purgeAt as string).getTime() - del).toBe(PROJECT_DELETION_GRACE_DAYS * DAY);
    });

    it('a leader (not the owner) may delete too', async () => {
      load(project({ ownerId: 'acc-other', work: { ...project().work, creators: [creator('acc-lead', 'leader')] } }));
      await expect(service.remove('acc-lead', 'lames-de-brume')).resolves.toBeDefined();
    });

    it('notifies every other collaborator, never the actor (nothing silent)', async () => {
      await service.remove('acc-lead', 'lames-de-brume');
      const to = notifications.create.mock.calls.map(([n]) => n.recipientId).sort();
      expect(to).toEqual(['acc-co', 'acc-yuki']);
      expect(notifications.create.mock.calls[0][0].message).toContain('Lames de brume');
      expect(notifications.create.mock.calls[0][0].message).not.toContain('—');
    });

    it('403 for a co-leader and a plain member, 404 for a non-member', async () => {
      await expect(service.remove('acc-co', 'lames-de-brume')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.remove('acc-yuki', 'lames-de-brume')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.remove('acc-stranger', 'lames-de-brume')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.project.updateMany).not.toHaveBeenCalled();
    });

    it('404 on an unknown slug', async () => {
      load(null);
      await expect(service.remove('acc-lead', 'nope')).rejects.toBeInstanceOf(NotFoundException);
    });

    it.each([
      ['the œuvre is online', { publishedAt: new Date(), chapters: [] }, {}],
      ['a chapter is published or scheduled', { publishedAt: null, chapters: [{ id: 'ch-1' }] }, {}],
      ['it is archived but was online', { publishedAt: null, chapters: [] }, { archivedPublishedAt: new Date() }],
    ])('409 when %s: a published work never silently vanishes', async (_label, workRow, projectOver) => {
      load(project(projectOver));
      prisma.work.findUnique.mockResolvedValue(workRow);
      await expect(service.remove('acc-lead', 'lames-de-brume')).rejects.toBeInstanceOf(ConflictException);
      // the check runs INSIDE the transaction, after the conditional stamp, so the throw rolls the stamp back
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.groupEvent.create).not.toHaveBeenCalled();
    });

    it('the stamp and the offline check share one transaction, stamp first: publish-vs-delete cannot interleave', async () => {
      const order: string[] = [];
      prisma.project.updateMany.mockImplementation(async () => (order.push('stamp'), { count: 1 }));
      prisma.work.findUnique.mockImplementation(async () => (order.push('check'), { publishedAt: null, chapters: [] }));
      await service.remove('acc-lead', 'lames-de-brume');
      expect(order).toEqual(['stamp', 'check']);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('a delete that loses the race to another delete returns the winner dates and writes nothing twice', async () => {
      const at = new Date('2026-12-01T10:00:00Z');
      prisma.project.findUnique.mockResolvedValueOnce(project()).mockResolvedValue(project({ deletedAt: at }));
      prisma.project.updateMany.mockResolvedValue({ count: 0 });
      const res = await service.remove('acc-lead', 'lames-de-brume');
      expect(res.deletedAt).toBe(at.toISOString());
      expect(prisma.groupEvent.create).not.toHaveBeenCalled();
    });

    it('is idempotent: an already deleted project returns its dates and writes nothing', async () => {
      const at = new Date('2026-12-01T10:00:00Z');
      load(project({ deletedAt: at }));
      const res = await service.remove('acc-lead', 'lames-de-brume');
      expect(res.deletedAt).toBe(at.toISOString());
      expect(prisma.project.updateMany).not.toHaveBeenCalled();
      expect(prisma.groupEvent.create).not.toHaveBeenCalled();
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('a notification failure never fails the delete, and never starves the other recipients', async () => {
      notifications.create.mockRejectedValueOnce(new Error('redis down')).mockResolvedValue(null);
      await expect(service.remove('acc-lead', 'lames-de-brume')).resolves.toBeDefined();
      expect(notifications.create).toHaveBeenCalledTimes(2);
    });
  });

  // Owner decision 2026-12-15 (Q1): « No restore for now ». The soft delete and the purge stay; no member restores.
  describe('no restore', () => {
    it('the service has no restore operation', () => {
      expect((service as unknown as Record<string, unknown>).restore).toBeUndefined();
    });

    it('the delete notification promises no restore, it gives the purge date', async () => {
      await service.remove('acc-lead', 'lames-de-brume');
      const message: string = notifications.create.mock.calls[0][0].message;
      expect(message).not.toMatch(/restaur/i);
      expect(message).toContain('supprimé définitivement le');
    });
  });
});
