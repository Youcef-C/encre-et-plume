import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { applyModeration, canRestoreItem, moderate, moderationViewer, staffLockedIds } from './moderation';

type History = { targetId: string; action: string; actorWasStaff: boolean }[];
const mkTx = (count = 1, role: string | null = 'maintainer', history: History = []) => ({
  comment: { updateMany: jest.fn().mockResolvedValue({ count }) },
  review: { updateMany: jest.fn().mockResolvedValue({ count }) },
  work: { updateMany: jest.fn().mockResolvedValue({ count }) },
  illustration: { updateMany: jest.fn().mockResolvedValue({ count }) },
  message: { updateMany: jest.fn().mockResolvedValue({ count }) },
  account: { findUnique: jest.fn().mockResolvedValue(role && { role }) },
  moderationAction: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue(history) }, // newest first
});

describe('applyModeration', () => {
  it.each([
    ['hide', ['visible'], 'hidden'],
    ['unhide', ['hidden', 'deleted'], 'visible'],
    ['delete', ['visible', 'hidden'], 'deleted'],
  ] as const)('%s moves %j to %s in one conditional update and writes the audit row with the role at action time', async (action, from, to) => {
    const tx = mkTx();
    expect(await applyModeration(tx as never, 'comment', 'c1', action, 'staff', { reportId: 'rep1' })).toBe(to);
    expect(tx.comment.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', status: { in: from } },
      data: expect.objectContaining({ status: to, moderatedById: 'staff', moderatedAt: expect.any(Date) }),
    });
    expect(tx.moderationAction.create).toHaveBeenCalledWith({ data: { targetType: 'comment', targetId: 'c1', action, actorId: 'staff', actorWasStaff: true, reportId: 'rep1', note: null } });
  });

  it('records an owner as not staff, and works on reviews', async () => {
    const tx = mkTx(1, 'utilisateur');
    await applyModeration(tx as never, 'review', 'r1', 'hide', 'owner');
    expect(tx.review.updateMany).toHaveBeenCalled();
    expect(tx.moderationAction.create.mock.calls[0][0].data).toMatchObject({ targetType: 'review', actorWasStaff: false, reportId: null });
  });

  it.each(['work', 'illustration'] as const)('AD-4: revokes and restores a %s through its moderation status, the motif on the audit row', async (kind) => {
    const tx = mkTx();
    expect(await applyModeration(tx as never, kind, 'x1', 'hide', 'staff', { note: 'Plagiat' })).toBe('hidden');
    // A draft is never revoked: only published content (the public rule's first half).
    expect(tx[kind].updateMany).toHaveBeenCalledWith({ where: { id: 'x1', moderationStatus: 'visible', publishedAt: { not: null } }, data: { moderationStatus: 'hidden' } });
    expect(tx.moderationAction.create.mock.calls[0][0].data).toMatchObject({ targetType: kind, targetId: 'x1', action: 'hide', note: 'Plagiat', actorWasStaff: true });
    expect(await applyModeration(tx as never, kind, 'x1', 'unhide', 'staff')).toBe('visible');
    expect(tx[kind].updateMany).toHaveBeenLastCalledWith({ where: { id: 'x1', moderationStatus: 'hidden' }, data: { moderationStatus: 'visible' } });
  });

  it('MC-10 × AD-5: a message is removed (tombstoned, never hard-deleted) with its report, and a restore clears both', async () => {
    const tx = mkTx();
    expect(await applyModeration(tx as never, 'message', 'm1', 'delete', 'staff', { reportId: 'rep1', note: 'Insultes' })).toBe('deleted');
    expect(tx.message.updateMany).toHaveBeenCalledWith({ where: { id: 'm1', removedAt: null }, data: { removedAt: expect.any(Date), removalReportId: 'rep1' } });
    expect(tx.moderationAction.create.mock.calls[0][0].data).toMatchObject({ targetType: 'message', targetId: 'm1', action: 'delete', reportId: 'rep1', note: 'Insultes', actorWasStaff: true });
    expect(await applyModeration(tx as never, 'message', 'm1', 'unhide', 'staff', { reportId: 'rep1' })).toBe('visible');
    expect(tx.message.updateMany).toHaveBeenLastCalledWith({ where: { id: 'm1', removedAt: { not: null } }, data: { removedAt: null, removalReportId: null } });
  });

  it('MC-10: a message is removed, never « hidden »', async () => {
    const tx = mkTx();
    await expect(applyModeration(tx as never, 'message', 'm1', 'hide', 'staff')).rejects.toThrow(BadRequestException);
    expect(tx.message.updateMany).not.toHaveBeenCalled();
  });

  it('AD-4: a work or an illustration is never deleted (credits and earnings stay)', async () => {
    const tx = mkTx();
    await expect(applyModeration(tx as never, 'work', 'w1', 'delete', 'staff')).rejects.toThrow(BadRequestException);
    expect(tx.work.updateMany).not.toHaveBeenCalled();
    expect(tx.moderationAction.create).not.toHaveBeenCalled();
  });

  it('409s and writes no audit row when the state is incompatible', async () => {
    const tx = mkTx(0);
    await expect(applyModeration(tx as never, 'comment', 'c1', 'hide', 'staff')).rejects.toThrow(ConflictException);
    expect(tx.moderationAction.create).not.toHaveBeenCalled();
  });
});

const prismaWith = (role: string | null, history: History = []) => {
  const tx = mkTx(1, role, history);
  return {
    tx,
    prisma: {
      account: { findUnique: jest.fn().mockResolvedValue(role && { role }) },
      moderationAction: { findMany: jest.fn().mockResolvedValue(history) }, // newest first, as the query orders it
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    },
  };
};

describe('moderationViewer', () => {
  it('is staff or an owner, never an anonymous viewer or another reader', async () => {
    expect(await moderationViewer(prismaWith('maintainer').prisma as never, 'u', [])).toEqual({ can: true, staff: true });
    expect(await moderationViewer(prismaWith('admin').prisma as never, 'u', [])).toEqual({ can: true, staff: true });
    expect(await moderationViewer(prismaWith('utilisateur').prisma as never, 'u', ['u'])).toEqual({ can: true, staff: false });
    expect((await moderationViewer(prismaWith('utilisateur').prisma as never, 'u', ['o'])).can).toBe(false);
    expect((await moderationViewer(prismaWith('editor').prisma as never, 'u', [])).can).toBe(false);
    expect((await moderationViewer(prismaWith(null).prisma as never, undefined, ['u'])).can).toBe(false);
  });
});

describe('staff lock (derived from the append-only history)', () => {
  const lock = (history: { action: string; actorWasStaff: boolean }[]) =>
    staffLockedIds(prismaWith('x', history.map((h) => ({ targetId: 'c1', ...h }))).prisma as never, 'comment', ['c1']);

  it('is locked while the latest hide or delete was by staff', async () => {
    expect((await lock([{ action: 'hide', actorWasStaff: true }])).has('c1')).toBe(true);
    expect((await lock([{ action: 'delete', actorWasStaff: true }, { action: 'hide', actorWasStaff: false }])).has('c1')).toBe(true);
  });
  it('is lifted by a staff unhide, whatever the mutable moderator column says', async () => {
    expect((await lock([{ action: 'unhide', actorWasStaff: true }, { action: 'hide', actorWasStaff: true }])).has('c1')).toBe(false);
  });
  it('never locks what only an owner moderated, or never moderated', async () => {
    expect((await lock([{ action: 'hide', actorWasStaff: false }])).has('c1')).toBe(false);
    expect((await lock([])).has('c1')).toBe(false);
  });
  it('skips the query without ids', async () => {
    const { prisma } = prismaWith('x');
    expect((await staffLockedIds(prisma as never, 'comment', [])).size).toBe(0);
    expect(prisma.moderationAction.findMany).not.toHaveBeenCalled();
  });
  it('canRestoreItem: staff always, an owner unless locked, nobody else', () => {
    const locked = new Set(['c1']);
    expect(canRestoreItem({ can: true, staff: true }, locked, 'c1')).toBe(true);
    expect(canRestoreItem({ can: true, staff: false }, locked, 'c1')).toBe(false);
    expect(canRestoreItem({ can: true, staff: false }, locked, 'c2')).toBe(true);
    expect(canRestoreItem({ can: false, staff: false }, new Set(), 'c2')).toBe(false);
  });
});

describe('moderate (authorization + transaction)', () => {
  it('lets staff act on any target', async () => {
    const { prisma, tx } = prismaWith('maintainer');
    expect(await moderate(prisma as never, 'comment', 'c1', ['o'], 'u', 'hide')).toEqual({ id: 'c1', status: 'hidden' });
    expect(tx.comment.updateMany).toHaveBeenCalled();
  });

  it('lets an owner act, and 403s everyone else without writing', async () => {
    const owner = prismaWith('utilisateur');
    expect((await moderate(owner.prisma as never, 'review', 'r1', ['u'], 'u', 'delete')).status).toBe('deleted');
    const other = prismaWith('utilisateur');
    await expect(moderate(other.prisma as never, 'review', 'r1', ['o'], 'u', 'hide')).rejects.toThrow(ForbiddenException);
    expect(other.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('staff hide: the owner is blocked from unhiding and from deleting, and nothing is audited', async () => {
    const { prisma, tx } = prismaWith('utilisateur', [{ targetId: 'c1', action: 'hide', actorWasStaff: true }]);
    await expect(moderate(prisma as never, 'comment', 'c1', ['u'], 'u', 'unhide')).rejects.toThrow(ForbiddenException);
    await expect(moderate(prisma as never, 'comment', 'c1', ['u'], 'u', 'delete')).rejects.toThrow(ForbiddenException);
    expect(tx.moderationAction.create).not.toHaveBeenCalled();
  });

  it('the staff lock answers 403 before a state mismatch (an owner re-hiding staff-hidden content)', async () => {
    const { prisma, tx } = prismaWith('utilisateur', [{ targetId: 'c1', action: 'hide', actorWasStaff: true }]);
    tx.comment.updateMany.mockResolvedValue({ count: 0 });
    await expect(moderate(prisma as never, 'comment', 'c1', ['u'], 'u', 'hide')).rejects.toThrow("Ce contenu a été modéré par l'équipe éditoriale.");
  });

  it('reads the staff lock inside the transaction, after the conditional write holds the row', async () => {
    const { prisma, tx } = prismaWith('utilisateur', [{ targetId: 'c1', action: 'hide', actorWasStaff: true }]);
    await expect(moderate(prisma as never, 'comment', 'c1', ['u'], 'u', 'unhide')).rejects.toThrow(ForbiddenException);
    expect(prisma.moderationAction.findMany).not.toHaveBeenCalled(); // never a read outside the transaction
    expect(tx.comment.updateMany.mock.invocationCallOrder[0]).toBeLessThan(tx.moderationAction.findMany.mock.invocationCallOrder[0]);
  });

  it('staff account deleted (no moderator left on the row): still locked, the history carries the role', async () => {
    const { prisma } = prismaWith('utilisateur', [{ targetId: 'c1', action: 'delete', actorWasStaff: true }]);
    await expect(moderate(prisma as never, 'comment', 'c1', ['u'], 'u', 'unhide')).rejects.toThrow(ForbiddenException);
  });

  it('staff unhide: the owner can act again', async () => {
    const { prisma } = prismaWith('utilisateur', [
      { targetId: 'c1', action: 'unhide', actorWasStaff: true },
      { targetId: 'c1', action: 'hide', actorWasStaff: true },
    ]);
    expect((await moderate(prisma as never, 'comment', 'c1', ['u'], 'u', 'hide')).status).toBe('hidden');
  });

  it('staff can still undo a staff decision', async () => {
    const { prisma } = prismaWith('admin', [{ targetId: 'c1', action: 'hide', actorWasStaff: true }]);
    expect((await moderate(prisma as never, 'comment', 'c1', [], 'a', 'unhide')).status).toBe('visible');
  });
});
