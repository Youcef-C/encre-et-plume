import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ReviewsService } from './reviews.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { BlocksService } from '../blocks/blocks.service';
import type { AgeGateService } from '../age-gate/age-gate.service';
import type { RedisService } from '../redis/redis.service';
import type { NotificationsService } from '../notifications/notifications.service';

const W = '0193a000-0000-7000-8000-000000000001';
const author = { displayName: 'Aya', profileSlug: 'aya' };
const row = (o: Record<string, unknown> = {}) => ({
  id: 'r1', authorId: 'u1', authorName: 'Aya', author, storyRating: 5, artRating: 4, text: 'Superbe', status: 'visible',
  createdAt: new Date('2026-12-01T10:00:00Z'), updatedAt: new Date('2026-12-01T10:00:00Z'), ...o,
});
const workRow = (o: Record<string, unknown> = {}) => ({ title: 'Brume', slug: 'brume', audienceRating: 'Tout public', creators: [{ accountId: 'owner' }], ...o });

function make() {
  const prisma = {
    work: { findFirst: jest.fn().mockResolvedValue(workRow()) },
    review: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      aggregate: jest.fn().mockResolvedValue({ _avg: { storyRating: 4, artRating: 5 }, _count: { _all: 3 } }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(row()),
      findFirstOrThrow: jest.fn().mockResolvedValue(row()),
    },
    account: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Aya', profileSlug: 'aya', role: 'utilisateur' }) },
    moderationAction: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (t: typeof prisma) => unknown) => fn(prisma));
  const blocks = {
    hiddenAuthorIds: jest.fn().mockResolvedValue(new Set<string>()),
    hiddenContent: jest.fn().mockResolvedValue(null),
  };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  const ageGate = { assertMayView18Plus: jest.fn().mockResolvedValue(undefined) };
  const redis = { del: jest.fn().mockResolvedValue(undefined) };
  const svc = new ReviewsService(prisma as unknown as PrismaService, blocks as unknown as BlocksService, notifications as unknown as NotificationsService, ageGate as unknown as AgeGateService, redis as unknown as RedisService);
  return { svc, prisma, blocks, notifications, ageGate, redis };
}

describe('ReviewsService.list', () => {
  it('404s on a work that is not public', async () => {
    const { svc, prisma } = make();
    prisma.work.findFirst.mockResolvedValue(null);
    await expect(svc.list(undefined, W, undefined)).rejects.toThrow(NotFoundException);
  });

  it('returns aggregates (global = mean of both dimensions), blanks hidden text, never loads deleted or erased authors', async () => {
    const { svc, prisma } = make();
    prisma.review.findMany.mockResolvedValue([row({ id: 'r2', status: 'hidden', text: 'secret' })]);
    const res = await svc.list(undefined, W, undefined);
    expect(res).toMatchObject({ story: 4, art: 5, global: 4.5, count: 3, nextCursor: null, mine: null });
    expect(res.reviews[0]).toMatchObject({ id: 'r2', hidden: true, text: '' });
    const where = prisma.review.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: ['visible', 'hidden'] });
    expect(where.OR).toEqual([{ authorId: null }, { authorId: { notIn: [] }, author: { deletedAt: null } }]);
    expect(prisma.review.aggregate.mock.calls[0][0].where.status).toBe('visible');
  });

  it('is all zeros without reviews', async () => {
    const { svc, prisma } = make();
    prisma.review.aggregate.mockResolvedValue({ _avg: { storyRating: null, artRating: null }, _count: { _all: 0 } });
    expect(await svc.list(undefined, W, undefined)).toMatchObject({ global: 0, story: 0, art: 0, count: 0 });
  });

  it('pages with a cursor', async () => {
    const { svc, prisma } = make();
    prisma.review.findMany.mockResolvedValue(Array.from({ length: 11 }, (_, i) => row({ id: `r${i}` })));
    const res = await svc.list(undefined, W, 'c0');
    expect(res.reviews).toHaveLength(10);
    expect(res.nextCursor).toBe('r9');
    expect(prisma.review.findMany.mock.calls[0][0].where.id).toEqual({ lt: 'c0' });
  });

  it('filters authors the viewer blocked or muted and returns the viewer own review', async () => {
    const { svc, prisma, blocks } = make();
    blocks.hiddenAuthorIds.mockResolvedValue(new Set(['bad']));
    prisma.review.findFirst.mockResolvedValue(row({ authorId: 'me' }));
    const res = await svc.list('me', W, undefined);
    expect(prisma.review.findMany.mock.calls[0][0].where.OR[1].authorId).toEqual({ notIn: ['bad'] });
    expect(res.mine?.id).toBe('r1');
  });

  it('a work hidden by a block pair answers 404', async () => {
    const { svc, blocks } = make();
    blocks.hiddenContent.mockResolvedValue({ workIds: new Set([W]) });
    await expect(svc.list('me', W, undefined)).rejects.toThrow(NotFoundException);
  });

  it('18+ work: the age gate decides, degraded identity is forwarded', async () => {
    const { svc, prisma, ageGate } = make();
    prisma.work.findFirst.mockResolvedValue(workRow({ audienceRating: '18+' }));
    ageGate.assertMayView18Plus.mockRejectedValue(new ForbiddenException());
    await expect(svc.list(undefined, W, undefined, true)).rejects.toThrow(ForbiddenException);
    expect(ageGate.assertMayView18Plus).toHaveBeenCalledWith(undefined, true);
  });
});

describe('ReviewsService.upsert', () => {
  const dto = { storyRating: 5, artRating: 4, text: '  Superbe  ' };
  const p2002 = Object.assign(new Error('unique'), { code: 'P2002' });

  it('creates the review, trimmed, and tells the creators with the review type', async () => {
    const { svc, prisma, notifications } = make();
    const res = await svc.upsert('u1', W, dto);
    expect(prisma.review.create.mock.calls[0][0].data).toMatchObject({ workId: W, authorId: 'u1', authorName: 'Aya', storyRating: 5, artRating: 4, text: 'Superbe' });
    expect(res).toMatchObject({ global: 4.5, count: 3, review: { id: 'r1' } });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'owner', type: 'review', refId: 'r1', sourceUserId: 'u1' }));
  });

  it('updates a visible review in one conditional statement and does not notify again', async () => {
    const { svc, prisma, notifications } = make();
    prisma.review.updateMany.mockResolvedValue({ count: 1 });
    await svc.upsert('u1', W, dto);
    expect(prisma.review.updateMany).toHaveBeenCalledWith({ where: { workId: W, authorId: 'u1', status: 'visible' }, data: { storyRating: 5, artRating: 4, text: 'Superbe' } });
    expect(prisma.review.create).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('a hidden or deleted review is never rewritten (the unique pair exists, no visible row to update)', async () => {
    const { svc, prisma } = make();
    prisma.review.create.mockRejectedValue(p2002);
    await expect(svc.upsert('u1', W, dto)).rejects.toThrow(ForbiddenException);
    expect(prisma.review.updateMany).toHaveBeenCalledTimes(2);
  });

  it('a double submit that loses the create race updates the winner instead', async () => {
    const { svc, prisma, notifications } = make();
    prisma.review.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    prisma.review.create.mockRejectedValue(p2002);
    await expect(svc.upsert('u1', W, dto)).resolves.toMatchObject({ review: { id: 'r1' } });
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('refuses to review a work the author creates', async () => {
    const { svc, prisma } = make();
    prisma.work.findFirst.mockResolvedValue(workRow({ creators: [{ accountId: 'u1' }] }));
    await expect(svc.upsert('u1', W, dto)).rejects.toThrow(ForbiddenException);
    expect(prisma.review.create).not.toHaveBeenCalled();
  });

  it('applies the visibility gates (404 unpublished, age gate, block pair)', async () => {
    const { svc, prisma, blocks, ageGate } = make();
    prisma.work.findFirst.mockResolvedValue(null);
    await expect(svc.upsert('u1', W, dto)).rejects.toThrow(NotFoundException);
    prisma.work.findFirst.mockResolvedValue(workRow({ audienceRating: '18+' }));
    ageGate.assertMayView18Plus.mockRejectedValue(new ForbiddenException());
    await expect(svc.upsert('u1', W, dto)).rejects.toThrow(ForbiddenException);
    ageGate.assertMayView18Plus.mockResolvedValue(undefined);
    blocks.hiddenContent.mockResolvedValue({ workIds: new Set([W]) });
    await expect(svc.upsert('u1', W, dto)).rejects.toThrow(NotFoundException);
  });
});

describe('ReviewsService moderation (AD-5)', () => {
  it('canModerate: a creator of the work or staff, not another reader', async () => {
    const { svc, prisma } = make();
    expect((await svc.list('reader', W, undefined)).canModerate).toBe(false);
    expect((await svc.list('owner', W, undefined)).canModerate).toBe(true);
    prisma.account.findUnique.mockResolvedValue({ role: 'maintainer' });
    expect((await svc.list('staff', W, undefined)).canModerate).toBe(true);
  });

  it('404s on an unknown review', async () => {
    const { svc } = make();
    await expect(svc.moderate('owner', 'r1', 'hide')).rejects.toThrow(NotFoundException);
  });

  it('a creator hides a review of their work and the audit row is written', async () => {
    const { svc, prisma } = make();
    prisma.review.findUnique.mockResolvedValue({ workId: W, work: { slug: 'brume' } });
    prisma.review.updateMany.mockResolvedValue({ count: 1 });
    expect(await svc.moderate('owner', 'r1', 'hide')).toEqual({ id: 'r1', status: 'hidden' });
    expect(prisma.moderationAction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ targetType: 'review', targetId: 'r1', action: 'hide' }) });
  });

  it('drops the cached work page after a moderation, so the count and the average do not lag', async () => {
    const { svc, prisma, redis } = make();
    prisma.review.findUnique.mockResolvedValue({ workId: W, work: { slug: 'brume' } });
    prisma.review.updateMany.mockResolvedValue({ count: 1 });
    await svc.moderate('owner', 'r1', 'delete');
    expect(redis.del).toHaveBeenCalledWith('work:brume');
  });

  it('canRestore is false for an owner on a staff-hidden review, true for staff', async () => {
    const { svc, prisma } = make();
    prisma.review.findMany.mockResolvedValue([row({ id: 'r2', status: 'hidden' })]);
    prisma.moderationAction.findMany.mockResolvedValue([{ targetId: 'r2', action: 'hide', actorWasStaff: true }]);
    expect((await svc.list('owner', W, undefined)).reviews[0].canRestore).toBe(false);
    prisma.account.findUnique.mockResolvedValue({ role: 'maintainer' });
    expect((await svc.list('staff', W, undefined)).reviews[0].canRestore).toBe(true);
  });

  it('another reader gets a 403', async () => {
    const { svc, prisma } = make();
    prisma.review.findUnique.mockResolvedValue({ workId: W, work: { slug: 'brume' } });
    await expect(svc.moderate('reader', 'r1', 'delete')).rejects.toThrow(ForbiddenException);
  });
});
