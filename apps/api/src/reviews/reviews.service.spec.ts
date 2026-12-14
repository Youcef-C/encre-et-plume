import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ReviewsService } from './reviews.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { BlocksService } from '../blocks/blocks.service';
import type { AgeGateService } from '../age-gate/age-gate.service';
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
      upsert: jest.fn().mockResolvedValue(row()),
    },
    account: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Aya', profileSlug: 'aya' }) },
  };
  const blocks = {
    hiddenAuthorIds: jest.fn().mockResolvedValue(new Set<string>()),
    hiddenContent: jest.fn().mockResolvedValue(null),
  };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  const ageGate = { assertMayView18Plus: jest.fn().mockResolvedValue(undefined) };
  const svc = new ReviewsService(prisma as unknown as PrismaService, blocks as unknown as BlocksService, notifications as unknown as NotificationsService, ageGate as unknown as AgeGateService);
  return { svc, prisma, blocks, notifications, ageGate };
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

  it('creates or updates the one review of the viewer, trimmed, and tells the creators', async () => {
    const { svc, prisma, notifications } = make();
    const res = await svc.upsert('u1', W, dto);
    const arg = prisma.review.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ workId_authorId: { workId: W, authorId: 'u1' } });
    expect(arg.create).toMatchObject({ workId: W, authorId: 'u1', authorName: 'Aya', storyRating: 5, artRating: 4, text: 'Superbe' });
    expect(arg.update).toEqual({ storyRating: 5, artRating: 4, text: 'Superbe' }); // never touches moderation state
    expect(res).toMatchObject({ global: 4.5, count: 3, review: { id: 'r1' } });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'owner', type: 'comment', sourceUserId: 'u1' }));
  });

  it('does not notify again when updating', async () => {
    const { svc, prisma, notifications } = make();
    prisma.review.findFirst.mockResolvedValue({ id: 'r1', status: 'visible' });
    await svc.upsert('u1', W, dto);
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('refuses to review a work the author creates', async () => {
    const { svc, prisma } = make();
    prisma.work.findFirst.mockResolvedValue(workRow({ creators: [{ accountId: 'u1' }] }));
    await expect(svc.upsert('u1', W, dto)).rejects.toThrow(ForbiddenException);
    expect(prisma.review.upsert).not.toHaveBeenCalled();
  });

  it('refuses a hidden or deleted review being rewritten (moderation is not undone by editing)', async () => {
    const { svc, prisma } = make();
    prisma.review.findFirst.mockResolvedValue({ id: 'r1', status: 'deleted' });
    await expect(svc.upsert('u1', W, dto)).rejects.toThrow(ForbiddenException);
    prisma.review.findFirst.mockResolvedValue({ id: 'r1', status: 'hidden' });
    await expect(svc.upsert('u1', W, dto)).rejects.toThrow(ForbiddenException);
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
