import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { PLUS18_GENRE_LABELS } from '@encre-et-plume/shared';
import { CommentsService } from './comments.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { BlocksService } from '../blocks/blocks.service';
import type { AgeGateService } from '../age-gate/age-gate.service';
import type { NotificationsService } from '../notifications/notifications.service';

const T = '0193a000-0000-7000-8000-000000000001';
const author = { id: 'u1', displayName: 'Aya', profileSlug: 'aya', avatar: null };
const row = (o: Record<string, unknown> = {}) => ({
  id: 'c1', authorId: 'u1', author, body: 'Superbe planche', heartCount: 2, status: 'visible', createdAt: new Date('2026-12-01T10:00:00Z'), ...o,
});

function make() {
  const tx = {
    commentHeart: { createMany: jest.fn().mockResolvedValue({ count: 1 }), deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    comment: { update: jest.fn().mockResolvedValue({ heartCount: 3 }), findUniqueOrThrow: jest.fn().mockResolvedValue({ heartCount: 2 }), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    moderationAction: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
    account: { findUnique: jest.fn().mockResolvedValue({ role: 'utilisateur' }) },
  };
  const prisma = {
    illustration: { findFirst: jest.fn().mockResolvedValue({ title: 'Aube', artistId: 'owner', genres: [] }) },
    chapter: { findFirst: jest.fn() },
    subscription: { count: jest.fn().mockResolvedValue(0) }, // MR-1: premium access (chapter-access)
    work: { findFirst: jest.fn() },
    comment: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue(row()),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    commentHeart: { findMany: jest.fn().mockResolvedValue([]) },
    account: { findUnique: jest.fn().mockResolvedValue({ role: 'utilisateur' }) },
    moderationAction: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const blocks = { hiddenAuthorIds: jest.fn().mockResolvedValue(new Set<string>()), isBlockedPair: jest.fn().mockResolvedValue(false) };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  const ageGate = { assertMayView18Plus: jest.fn().mockResolvedValue(undefined) };
  const svc = new CommentsService(prisma as unknown as PrismaService, blocks as unknown as BlocksService, notifications as unknown as NotificationsService, ageGate as unknown as AgeGateService);
  return { svc, prisma, tx, blocks, notifications, ageGate };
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
    prisma.chapter.findFirst.mockResolvedValue({ number: 2, allowComments: false, premium: false, work: { title: 'Brume', slug: 'brume', audienceRating: 'Tout public', creators: [] } });
    const rows = Array.from({ length: 21 }, (_, i) => row({ id: `c${i}` }));
    prisma.comment.findMany.mockResolvedValueOnce(rows).mockResolvedValueOnce([]);
    const res = await svc.list(undefined, { targetType: 'chapter', targetId: T });
    expect(res.items).toHaveLength(20);
    expect(res.nextCursor).toBe('c19');
    expect(res.allowComments).toBe(false);
  });
});

const nsfwGenre = () => PLUS18_GENRE_LABELS[0];

describe('access gates (18+, premium, erased authors)', () => {
  const adultIllustration = () => ({ title: 'Nuit', artistId: 'owner', genres: [nsfwGenre()] });

  it('18+ illustration: the age gate runs on list, post and heart, and its refusal propagates', async () => {
    const { svc, prisma, ageGate } = make();
    prisma.illustration.findFirst.mockResolvedValue(adultIllustration());
    prisma.comment.findFirst.mockResolvedValue({ authorId: 'u9', targetType: 'illustration', targetId: T });
    ageGate.assertMayView18Plus.mockRejectedValue(new ForbiddenException('Ce contenu est réservé aux adultes.'));
    await expect(svc.list('minor', { targetType: 'illustration', targetId: T })).rejects.toThrow(ForbiddenException);
    await expect(svc.create('minor', { targetType: 'illustration', targetId: T, body: 'x' })).rejects.toThrow(ForbiddenException);
    await expect(svc.heart('minor', 'c1', true)).rejects.toThrow(ForbiddenException);
    expect(prisma.comment.create).not.toHaveBeenCalled();
  });

  it('a degraded identity gets a 503 on 18+ content, never the thread', async () => {
    const { svc, prisma, ageGate } = make();
    prisma.illustration.findFirst.mockResolvedValue(adultIllustration());
    ageGate.assertMayView18Plus.mockRejectedValue(new ServiceUnavailableException());
    await expect(svc.list(undefined, { targetType: 'illustration', targetId: T }, true)).rejects.toThrow(ServiceUnavailableException);
    expect(ageGate.assertMayView18Plus).toHaveBeenCalledWith(undefined, true);
  });

  it('a visitor follows the existing D3 rule (the gate decides, not the comments)', async () => {
    const { svc, prisma, ageGate } = make();
    prisma.illustration.findFirst.mockResolvedValue(adultIllustration());
    await expect(svc.list(undefined, { targetType: 'illustration', targetId: T })).resolves.toBeDefined();
    expect(ageGate.assertMayView18Plus).toHaveBeenCalledWith(undefined, false);
  });

  it('a non-18+ target never calls the age gate', async () => {
    const { svc, ageGate } = make();
    await svc.list('u1', { targetType: 'illustration', targetId: T });
    expect(ageGate.assertMayView18Plus).not.toHaveBeenCalled();
  });

  it('18+ work rating gates a chapter thread', async () => {
    const { svc, prisma, ageGate } = make();
    prisma.chapter.findFirst.mockResolvedValue({ number: 1, allowComments: true, premium: false, work: { title: 'B', slug: 'b', audienceRating: '18+', creators: [] } });
    await svc.list('u1', { targetType: 'chapter', targetId: T });
    expect(ageGate.assertMayView18Plus).toHaveBeenCalledWith('u1', false);
  });

  it('a premium chapter keeps its comments locked like the reader does', async () => {
    const { svc, prisma } = make();
    prisma.chapter.findFirst.mockResolvedValue({ number: 1, allowComments: true, premium: true, work: { title: 'B', slug: 'b', audienceRating: 'Tout public', creators: [] } });
    await expect(svc.list('u1', { targetType: 'chapter', targetId: T })).rejects.toMatchObject({ response: { reason: 'premium' } });
    await expect(svc.create('u1', { targetType: 'chapter', targetId: T, body: 'x' })).rejects.toThrow(ForbiddenException);
    expect(prisma.comment.create).not.toHaveBeenCalled();
  });

  it('MR-1: an active supporter of the work reads a premium chapter\'s comments (same decision as the reader)', async () => {
    const { svc, prisma } = make();
    prisma.chapter.findFirst.mockResolvedValue({ number: 1, allowComments: true, premium: true, workId: 'w1', work: { title: 'B', slug: 'b', audienceRating: 'Tout public', creators: [] } });
    prisma.subscription.count.mockResolvedValue(1);
    await expect(svc.list('u1', { targetType: 'chapter', targetId: T })).resolves.toBeDefined();
    expect(prisma.subscription.count).toHaveBeenCalledWith({
      where: { supporterId: 'u1', scope: 'project', scopeId: 'w1', OR: [{ status: { in: ['active', 'past_due', 'cancelled'] }, currentPeriodEnd: { gt: expect.any(Date) } }, { status: 'active', currentPeriodEnd: { gt: expect.any(Date) } }] },
    });
  });

  it('erased authors are filtered from the list, the total, parents and hearts', async () => {
    const { svc, prisma } = make();
    await svc.list('u1', { targetType: 'illustration', targetId: T });
    expect(prisma.comment.findMany.mock.calls[0][0].where.OR[0].author).toEqual({ deletedAt: null });
    expect(prisma.comment.count.mock.calls[0][0].where.author).toEqual({ deletedAt: null });
    prisma.comment.findFirst.mockResolvedValue({ authorId: 'u9' });
    await svc.create('u1', { targetType: 'illustration', targetId: T, body: 'x', parentId: 'p1' });
    expect(prisma.comment.findFirst.mock.calls[0][0].where.author).toEqual({ deletedAt: null });
  });

  it('F-14: replies under an erased author\'s comment stay, under a « Commentaire supprimé » placeholder parent', async () => {
    const { svc, prisma } = make();
    const erased = { id: 'gone', displayName: 'Yuki Moreau', profileSlug: 'yuki', avatar: 'a.webp', deletedAt: new Date('2026-12-10') };
    prisma.comment.findMany.mockImplementation(async (args: { where: { parentId: unknown } }) =>
      args.where.parentId === null
        ? [row({ id: 'c9', authorId: 'gone', author: erased, body: '', heartCount: 4 })]
        : [{ ...row({ id: 'r1', body: 'Merci' }), parentId: 'c9' }],
    );
    const res = await svc.list('u1', { targetType: 'illustration', targetId: T });
    // A top-level comment shows when its author is live, or when a reply that would be shown hangs under it.
    const where = prisma.comment.findMany.mock.calls[0][0].where;
    expect(where.author).toBeUndefined();
    expect(where.OR).toEqual([
      { author: { deletedAt: null } },
      { replies: { some: expect.objectContaining({ author: { deletedAt: null }, status: { in: ['visible', 'hidden'] } }) } },
    ]);
    // The placeholder carries nothing of the person (erasure is async: the name may still be live).
    expect(res.items[0]).toEqual(expect.objectContaining({
      id: 'c9', deleted: true, authorId: '', authorName: 'Utilisateur supprimé', authorSlug: '', authorAvatar: null,
      body: '', hidden: false, heartCount: 0, canRestore: false,
    }));
    expect(res.items[0].replies.map((r) => r.body)).toEqual(['Merci']);
  });

  it('the total skips blocked and muted authors too', async () => {
    const { svc, prisma, blocks } = make();
    blocks.hiddenAuthorIds.mockResolvedValue(new Set(['bad']));
    await svc.list('u1', { targetType: 'illustration', targetId: T });
    expect(prisma.comment.count.mock.calls[0][0].where.authorId).toEqual({ notIn: ['bad'] });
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
    prisma.chapter.findFirst.mockResolvedValue({ number: 1, allowComments: false, premium: false, work: { title: 'B', slug: 'b', audienceRating: 'Tout public', creators: [] } });
    await expect(svc.create('u1', { ...dto, targetType: 'chapter' })).rejects.toThrow(ForbiddenException);
  });

  it('replies only to a visible top-level comment of the same target, and notifies its author', async () => {
    const { svc, prisma, notifications } = make();
    prisma.comment.findFirst.mockResolvedValue({ authorId: 'u9' });
    await svc.create('u1', { ...dto, parentId: 'p1' });
    expect(prisma.comment.findFirst.mock.calls[0][0].where).toEqual({
      id: 'p1', targetType: 'illustration', targetId: T, parentId: null, status: 'visible', author: { deletedAt: null },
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

describe('CommentsService moderation (AD-5)', () => {
  it('canModerate is true for staff and for an owner of the target, false for any other reader', async () => {
    const { svc, prisma } = make();
    expect((await svc.list('reader', { targetType: 'illustration', targetId: T })).canModerate).toBe(false);
    expect((await svc.list('owner', { targetType: 'illustration', targetId: T })).canModerate).toBe(true);
    prisma.account.findUnique.mockResolvedValue({ role: 'maintainer' });
    expect((await svc.list('staff', { targetType: 'illustration', targetId: T })).canModerate).toBe(true);
    expect((await svc.list(undefined, { targetType: 'illustration', targetId: T })).canModerate).toBe(false);
  });

  it('moderate 404s on an unknown comment', async () => {
    const { svc, prisma } = make();
    await expect(svc.moderate('owner', 'c1', 'hide')).rejects.toThrow(NotFoundException);
  });

  it('an owner of the target hides a comment, with the audit row in the same transaction', async () => {
    const { svc, prisma, tx } = make();
    prisma.comment.findUnique.mockResolvedValue({ targetType: 'illustration', targetId: T });
    expect(await svc.moderate('owner', 'c1', 'hide')).toEqual({ id: 'c1', status: 'hidden' });
    expect(tx.comment.updateMany).toHaveBeenCalled();
    expect(tx.moderationAction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ targetType: 'comment', targetId: 'c1', action: 'hide', actorId: 'owner' }) });
  });

  it('another reader gets a 403 and nothing is written', async () => {
    const { svc, prisma, tx } = make();
    prisma.comment.findUnique.mockResolvedValue({ targetType: 'illustration', targetId: T });
    await expect(svc.moderate('reader', 'c1', 'delete')).rejects.toThrow(ForbiddenException);
    expect(tx.comment.updateMany).not.toHaveBeenCalled();
  });

  it('staff moderate a comment whose target is no longer public', async () => {
    const { svc, prisma } = make();
    prisma.account.findUnique.mockResolvedValue({ role: 'admin' });
    prisma.illustration.findFirst.mockResolvedValue(null);
    prisma.comment.findUnique.mockResolvedValue({ targetType: 'illustration', targetId: T });
    expect((await svc.moderate('staff', 'c1', 'unhide')).status).toBe('visible');
  });

  it('the owner is offered « Rétablir » only on items staff did not moderate (server-computed)', async () => {
    const { svc, prisma } = make();
    prisma.comment.findMany.mockImplementation(async (a: { where: { parentId: unknown } }) =>
      a.where.parentId === null ? [row({ id: 'h1', status: 'hidden' }), row({ id: 'h2', status: 'hidden' })] : [],
    );
    prisma.moderationAction.findMany.mockResolvedValue([{ targetId: 'h1', action: 'hide', actorWasStaff: true }]);
    const res = await svc.list('owner', { targetType: 'illustration', targetId: T });
    expect(res.items.map((i) => [i.id, i.canRestore])).toEqual([['h1', false], ['h2', true]]);
  });

  it('a staff-deleted comment lets nobody under it be counted, hearted or reported (read side)', async () => {
    const { svc, prisma } = make();
    await svc.list(undefined, { targetType: 'illustration', targetId: T });
    expect(prisma.comment.count.mock.calls[0][0].where.OR).toEqual([{ parentId: null }, { parent: { status: { not: 'deleted' } } }]);
    prisma.comment.findFirst.mockResolvedValue(null);
    await expect(svc.heart('u', 'reply1', true)).rejects.toThrow(NotFoundException);
    expect(prisma.comment.findFirst.mock.calls[0][0].where.OR).toEqual([{ parentId: null }, { parent: { status: { not: 'deleted' } } }]);
  });
});
