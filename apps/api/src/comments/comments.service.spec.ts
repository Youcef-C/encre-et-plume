import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { CommentsService } from './comments.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { BlocksService } from '../blocks/blocks.service';
import type { NotificationsService } from '../notifications/notifications.service';

const T = '0193a000-0000-7000-8000-000000000001';
const author = { id: 'u1', displayName: 'Aya', profileSlug: 'aya', avatar: null };
const row = (o: Record<string, unknown> = {}) => ({
  id: 'c1', authorId: 'u1', author, body: 'Superbe planche', heartCount: 2, status: 'visible', createdAt: new Date('2026-12-01T10:00:00Z'), ...o,
});

function make() {
  const tx = {
    commentHeart: { createMany: jest.fn().mockResolvedValue({ count: 1 }), deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    comment: { update: jest.fn().mockResolvedValue({ heartCount: 3 }), findUniqueOrThrow: jest.fn().mockResolvedValue({ heartCount: 2 }) },
  };
  const prisma = {
    illustration: { findFirst: jest.fn().mockResolvedValue({ title: 'Aube', artistId: 'owner' }) },
    chapter: { findFirst: jest.fn() },
    work: { findFirst: jest.fn() },
    comment: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue(row()),
    },
    commentHeart: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const blocks = { hiddenAuthorIds: jest.fn().mockResolvedValue(new Set<string>()), isBlockedPair: jest.fn().mockResolvedValue(false) };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  const svc = new CommentsService(prisma as unknown as PrismaService, blocks as unknown as BlocksService, notifications as unknown as NotificationsService);
  return { svc, prisma, tx, blocks, notifications };
}

describe('CommentsService.list', () => {
  it('404s on a target that is not public', async () => {
    const { svc, prisma } = make();
    prisma.illustration.findFirst.mockResolvedValue(null);
    await expect(svc.list(undefined, { targetType: 'illustration', targetId: T })).rejects.toThrow(NotFoundException);
  });

  it('nests replies, blanks a hidden body, and never loads deleted rows', async () => {
    const { svc, prisma } = make();
    prisma.comment.findMany.mockImplementation(async (args: { where: { parentId: unknown } }) =>
      args.where.parentId === null ? [row({ id: 'c2', status: 'hidden', body: 'secret' })] : [{ ...row({ id: 'r1', body: 'Merci' }), parentId: 'c2' }],
    );
    prisma.comment.count.mockResolvedValue(2);
    const res = await svc.list(undefined, { targetType: 'illustration', targetId: T });
    expect(res.total).toBe(2);
    expect(res.items[0]).toMatchObject({ id: 'c2', hidden: true, body: '', viewerHearted: false });
    expect(res.items[0].replies.map((r) => r.body)).toEqual(['Merci']);
    const where = prisma.comment.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: ['visible', 'hidden'] });
  });

  it('filters authors the viewer blocked or muted, and marks the hearts they gave', async () => {
    const { svc, prisma, blocks } = make();
    blocks.hiddenAuthorIds.mockResolvedValue(new Set(['bad']));
    prisma.comment.findMany.mockResolvedValueOnce([row()]).mockResolvedValueOnce([]);
    prisma.commentHeart.findMany.mockResolvedValue([{ commentId: 'c1' }]);
    const res = await svc.list('viewer', { targetType: 'illustration', targetId: T });
    expect(prisma.comment.findMany.mock.calls[0][0].where.authorId).toEqual({ notIn: ['bad'] });
    expect(res.items[0].viewerHearted).toBe(true);
  });

  it('pages with a cursor and reports allowComments', async () => {
    const { svc, prisma } = make();
    prisma.chapter.findFirst.mockResolvedValue({ number: 2, allowComments: false, work: { title: 'Brume', slug: 'brume', creators: [] } });
    const rows = Array.from({ length: 21 }, (_, i) => row({ id: `c${i}` }));
    prisma.comment.findMany.mockResolvedValueOnce(rows).mockResolvedValueOnce([]);
    const res = await svc.list(undefined, { targetType: 'chapter', targetId: T });
    expect(res.items).toHaveLength(20);
    expect(res.nextCursor).toBe('c19');
    expect(res.allowComments).toBe(false);
  });
});

describe('CommentsService.create', () => {
  const dto = { targetType: 'illustration', targetId: T, body: '  Bravo  ' } as const;

  it('stores the trimmed body under the session account and notifies the owner', async () => {
    const { svc, prisma, notifications } = make();
    const out = await svc.create('u1', dto);
    expect(prisma.comment.create.mock.calls[0][0].data).toMatchObject({ authorId: 'u1', body: 'Bravo', targetType: 'illustration', targetId: T, parentId: null });
    expect(out.id).toBe('c1');
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'owner', type: 'comment', sourceUserId: 'u1' }));
  });

  it('does not notify yourself', async () => {
    const { svc, notifications } = make();
    await svc.create('owner', dto);
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('rejects whitespace-only bodies', async () => {
    const { svc } = make();
    await expect(svc.create('u1', { ...dto, body: '   ' })).rejects.toThrow(BadRequestException);
  });

  it('refuses a chapter whose owner turned comments off', async () => {
    const { svc, prisma } = make();
    prisma.chapter.findFirst.mockResolvedValue({ number: 1, allowComments: false, work: { title: 'B', slug: 'b', creators: [] } });
    await expect(svc.create('u1', { ...dto, targetType: 'chapter' })).rejects.toThrow(ForbiddenException);
  });

  it('replies only to a visible top-level comment of the same target, and notifies its author', async () => {
    const { svc, prisma, notifications } = make();
    prisma.comment.findFirst.mockResolvedValue({ authorId: 'u9' });
    await svc.create('u1', { ...dto, parentId: 'p1' });
    expect(prisma.comment.findFirst.mock.calls[0][0].where).toEqual({
      id: 'p1', targetType: 'illustration', targetId: T, parentId: null, status: 'visible',
    });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'u9' }));
    expect(notifications.create).toHaveBeenCalledTimes(1);
  });

  it('400s on a parent that is not valid for this target', async () => {
    const { svc } = make();
    await expect(svc.create('u1', { ...dto, parentId: 'nope' })).rejects.toThrow(BadRequestException);
  });

  it('404s when replying to someone in a block pair with you', async () => {
    const { svc, prisma, blocks } = make();
    prisma.comment.findFirst.mockResolvedValue({ authorId: 'u9' });
    blocks.isBlockedPair.mockResolvedValue(true);
    await expect(svc.create('u1', { ...dto, parentId: 'p1' })).rejects.toThrow(NotFoundException);
    expect(prisma.comment.create).not.toHaveBeenCalled();
  });

  it('a notification failure never fails the post', async () => {
    const { svc, notifications } = make();
    notifications.create.mockRejectedValue(new Error('boom'));
    await expect(svc.create('u1', dto)).resolves.toBeDefined();
  });
});

describe('CommentsService.heart', () => {
  const visible = { authorId: 'u9', targetType: 'illustration', targetId: T };

  it('hearts once and bumps the counter in the same transaction', async () => {
    const { svc, prisma, tx } = make();
    prisma.comment.findFirst.mockResolvedValue(visible);
    await expect(svc.heart('u1', 'c1', true)).resolves.toEqual({ heartCount: 3, viewerHearted: true });
    expect(tx.comment.update).toHaveBeenCalledWith(expect.objectContaining({ data: { heartCount: { increment: 1 } } }));
  });

  it('is idempotent: a repeated heart leaves the counter alone', async () => {
    const { svc, prisma, tx } = make();
    prisma.comment.findFirst.mockResolvedValue(visible);
    tx.commentHeart.createMany.mockResolvedValue({ count: 0 });
    await expect(svc.heart('u1', 'c1', true)).resolves.toEqual({ heartCount: 2, viewerHearted: true });
    expect(tx.comment.update).not.toHaveBeenCalled();
  });

  it('unhearts and decrements only when a heart existed', async () => {
    const { svc, prisma, tx } = make();
    prisma.comment.findFirst.mockResolvedValue(visible);
    await svc.heart('u1', 'c1', false);
    expect(tx.comment.update).toHaveBeenCalledWith(expect.objectContaining({ data: { heartCount: { decrement: 1 } } }));
    tx.comment.update.mockClear();
    tx.commentHeart.deleteMany.mockResolvedValue({ count: 0 });
    await svc.heart('u1', 'c1', false);
    expect(tx.comment.update).not.toHaveBeenCalled();
  });

  it('404s on a missing or hidden comment, or a blocked pair', async () => {
    const { svc, prisma, blocks } = make();
    await expect(svc.heart('u1', 'c1', true)).rejects.toThrow(NotFoundException);
    prisma.comment.findFirst.mockResolvedValue(visible);
    blocks.isBlockedPair.mockResolvedValue(true);
    await expect(svc.heart('u1', 'c1', true)).rejects.toThrow(NotFoundException);
  });
});
