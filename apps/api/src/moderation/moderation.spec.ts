import { ConflictException, ForbiddenException } from '@nestjs/common';
import { applyModeration, canModerate, moderate } from './moderation';

const mkTx = (count = 1) => ({
  comment: { updateMany: jest.fn().mockResolvedValue({ count }) },
  review: { updateMany: jest.fn().mockResolvedValue({ count }) },
  moderationAction: { create: jest.fn().mockResolvedValue({}) },
});

describe('applyModeration', () => {
  it.each([
    ['hide', ['visible'], 'hidden'],
    ['unhide', ['hidden', 'deleted'], 'visible'],
    ['delete', ['visible', 'hidden'], 'deleted'],
  ] as const)('%s moves %j to %s in one conditional update and writes the audit row', async (action, from, to) => {
    const tx = mkTx();
    const status = await applyModeration(tx as never, 'comment', 'c1', action, 'staff', 'rep1');
    expect(status).toBe(to);
    expect(tx.comment.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', status: { in: from } },
      data: expect.objectContaining({ status: to, moderatedById: 'staff', moderatedAt: expect.any(Date) }),
    });
    expect(tx.moderationAction.create).toHaveBeenCalledWith({ data: { targetType: 'comment', targetId: 'c1', action, actorId: 'staff', reportId: 'rep1' } });
  });

  it('works on reviews', async () => {
    const tx = mkTx();
    await applyModeration(tx as never, 'review', 'r1', 'hide', 'staff');
    expect(tx.review.updateMany).toHaveBeenCalled();
    expect(tx.moderationAction.create.mock.calls[0][0].data).toMatchObject({ targetType: 'review', reportId: null });
  });

  it('409s and writes no audit row when the state is incompatible', async () => {
    const tx = mkTx(0);
    await expect(applyModeration(tx as never, 'comment', 'c1', 'hide', 'staff')).rejects.toThrow(ConflictException);
    expect(tx.moderationAction.create).not.toHaveBeenCalled();
  });
});

describe('canModerate', () => {
  const prisma = (role: string | null) => ({ account: { findUnique: jest.fn().mockResolvedValue(role && { role }) } });
  it('is staff or an owner, never an anonymous viewer or another reader', async () => {
    expect(await canModerate(prisma('maintainer') as never, 'u', [])).toBe(true);
    expect(await canModerate(prisma('admin') as never, 'u', [])).toBe(true);
    expect(await canModerate(prisma('utilisateur') as never, 'u', ['u'])).toBe(true);
    expect(await canModerate(prisma('utilisateur') as never, 'u', ['o'])).toBe(false);
    expect(await canModerate(prisma('editor') as never, 'u', [])).toBe(false);
    expect(await canModerate(prisma(null) as never, undefined, ['u'])).toBe(false);
  });
});

describe('moderate (authorization + transaction)', () => {
  const make = (role: string, moderatorRole: string | null = null) => {
    const tx = mkTx();
    const prisma = {
      account: { findUnique: jest.fn().mockResolvedValue({ role }) },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    return { tx, prisma, row: { moderatedBy: moderatorRole ? { role: moderatorRole } : null } };
  };

  it('lets staff act on any target', async () => {
    const { prisma, tx, row } = make('maintainer');
    expect(await moderate(prisma as never, 'comment', 'c1', row, ['o'], 'u', 'hide')).toEqual({ id: 'c1', status: 'hidden' });
    expect(tx.comment.updateMany).toHaveBeenCalled();
  });

  it('lets an owner of the work act, and 403s everyone else without writing', async () => {
    const owner = make('utilisateur');
    expect((await moderate(owner.prisma as never, 'review', 'r1', owner.row, ['u'], 'u', 'delete')).status).toBe('deleted');
    const other = make('utilisateur');
    await expect(moderate(other.prisma as never, 'review', 'r1', other.row, ['o'], 'u', 'hide')).rejects.toThrow(ForbiddenException);
    expect(other.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('never lets an owner undo or alter what the editorial staff decided', async () => {
    const { prisma, row } = make('utilisateur', 'maintainer');
    await expect(moderate(prisma as never, 'comment', 'c1', row, ['u'], 'u', 'unhide')).rejects.toThrow(ForbiddenException);
    await expect(moderate(prisma as never, 'comment', 'c1', row, ['u'], 'u', 'delete')).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
