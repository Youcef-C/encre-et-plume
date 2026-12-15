import { PUBLIC_CONTENT, contentOwnerIds, isPublicContent, mayViewHidden, revokeNotices } from './visibility';

const prismaWith = (o: { role?: string | null; creators?: string[]; artistId?: string | null; history?: { targetId: string; note: string | null; createdAt: Date }[] } = {}) => ({
  account: { findUnique: jest.fn().mockResolvedValue(o.role ? { role: o.role } : null) },
  workCreator: { findMany: jest.fn().mockResolvedValue((o.creators ?? []).map((accountId) => ({ accountId }))) },
  illustration: { findUnique: jest.fn().mockResolvedValue(o.artistId === undefined ? null : { artistId: o.artistId }) },
  moderationAction: { findMany: jest.fn().mockResolvedValue(o.history ?? []) },
});

describe('AD-4 public visibility', () => {
  it('is published AND not revoked, in one where fragment', () => {
    expect(PUBLIC_CONTENT).toEqual({ publishedAt: { not: null }, moderationStatus: 'visible' });
    expect(isPublicContent({ publishedAt: new Date(), moderationStatus: 'visible' })).toBe(true);
    expect(isPublicContent({ publishedAt: new Date(), moderationStatus: 'hidden' })).toBe(false);
    expect(isPublicContent({ publishedAt: null, moderationStatus: 'visible' })).toBe(false);
  });

  it('owners are the current creators of a work (retired ones keep the credit, not the access) or the artist', async () => {
    const p = prismaWith({ creators: ['a', 'b'], artistId: 'c' });
    expect(await contentOwnerIds(p as never, 'work', 'w1')).toEqual(['a', 'b']);
    expect(p.workCreator.findMany).toHaveBeenCalledWith({ where: { workId: 'w1', retiredAt: null }, select: { accountId: true } });
    expect(await contentOwnerIds(p as never, 'illustration', 'i1')).toEqual(['c']);
    expect(await contentOwnerIds(prismaWith({ artistId: null }) as never, 'illustration', 'i1')).toEqual([]);
  });

  it('a revoked item stays readable by its creators and the staff only', async () => {
    expect(await mayViewHidden(prismaWith({ role: 'utilisateur', creators: ['u'] }) as never, 'u', 'work', 'w1')).toBe(true);
    expect(await mayViewHidden(prismaWith({ role: 'maintainer' }) as never, 's', 'work', 'w1')).toBe(true);
    expect(await mayViewHidden(prismaWith({ role: 'utilisateur', creators: ['o'] }) as never, 'u', 'work', 'w1')).toBe(false);
    expect(await mayViewHidden(prismaWith({ role: 'editor', artistId: 'o' }) as never, 'u', 'illustration', 'i1')).toBe(false);
    const anon = prismaWith({ creators: ['u'] });
    expect(await mayViewHidden(anon as never, undefined, 'work', 'w1')).toBe(false);
    expect(anon.account.findUnique).not.toHaveBeenCalled();
  });

  it('the notice is the latest revoke from the append-only history', async () => {
    const at = new Date('2026-12-10T10:00:00Z');
    const p = prismaWith({ history: [
      { targetId: 'w1', note: 'Plagiat', createdAt: at },
      { targetId: 'w1', note: 'Ancien motif', createdAt: new Date('2026-11-01') },
    ] });
    const notices = await revokeNotices(p as never, 'work', ['w1']);
    expect(notices.get('w1')).toEqual({ motif: 'Plagiat', at: at.toISOString() });
    expect(p.moderationAction.findMany.mock.calls[0][0].where).toEqual({ targetType: 'work', targetId: { in: ['w1'] }, action: 'hide' });
    expect((await revokeNotices(p as never, 'work', [])).size).toBe(0);
    // Hidden without any revoke in the history (a direct DB fix): the stored status still decides, undated.
    expect((await revokeNotices(prismaWith() as never, 'work', ['w9'])).get('w9')).toEqual({ motif: null, at: null });
  });
});
