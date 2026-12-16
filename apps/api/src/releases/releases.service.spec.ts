import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ReleasesService } from './releases.service';

const row = (o: Record<string, unknown> = {}) => ({
  id: 'ch-1', number: 3, title: null, status: 'scheduled', publishAt: new Date('2026-12-20T17:00:00Z'), premium: true,
  work: { id: 'w-1', slug: 'ao', title: 'Ao', coverImage: null, genre: 'Shōnen', format: 'Manga', audienceRating: '18+' }, ...o,
});

describe('ReleasesService.list', () => {
  let prisma: any;
  let svc: ReleasesService;
  beforeEach(() => {
    prisma = {
      chapter: { findMany: jest.fn().mockResolvedValue([row()]) },
      releaseFollow: { findMany: jest.fn().mockResolvedValue([{ workId: 'w-1' }]), createMany: jest.fn(), deleteMany: jest.fn(), findUnique: jest.fn() },
      contest: { findMany: jest.fn().mockResolvedValue([{ id: 'k1', title: 'Encrage', startAt: null, publishedAt: new Date('2026-12-10T00:00:00Z'), endsAt: new Date('2026-12-30T00:00:00Z') }]) },
      work: { findFirst: jest.fn().mockResolvedValue({ id: 'w-1' }) },
    };
    svc = new ReleasesService(prisma);
  });
  const q = { from: '2026-12-14T00:00:00Z', to: '2026-12-21T00:00:00Z' };

  it('reads only public works (PUBLIC_CONTENT), not deleted/archived projects, in a windowed status+publishAt query', async () => {
    await svc.list(q);
    const arg = prisma.chapter.findMany.mock.calls[0][0];
    expect(arg.where.status).toEqual({ in: ['scheduled', 'published'] });
    expect(arg.where.publishAt).toEqual({ gte: new Date(q.from), lt: new Date(q.to) });
    expect(arg.where.work).toMatchObject({ publishedAt: { not: null }, moderationStatus: 'visible', NOT: { project: { OR: expect.any(Array) } } });
    expect(arg.take).toBe(501);
  });

  it('maps an item: premium only flagged, 18+ flagged, untitled chapter, per-viewer isFollowed', async () => {
    const [it] = (await svc.list(q, 'me')).items;
    expect(it).toMatchObject({ chapterTitle: '', premium: true, is18plus: true, status: 'scheduled', isFollowed: true, releaseAt: '2026-12-20T17:00:00.000Z' });
    expect(Object.keys(it)).not.toContain('pages');
    expect((await svc.list(q)).items[0]!.isFollowed).toBe(false);
  });

  it('flags a window cut at 500 rows and drops the probe row', async () => {
    prisma.chapter.findMany.mockResolvedValue(Array.from({ length: 501 }, (_, i) => row({ id: `c${i}` })));
    const r = await svc.list(q);
    expect(r.truncated).toBe(true);
    expect(r.items).toHaveLength(500);
    prisma.chapter.findMany.mockResolvedValue([row()]);
    expect((await svc.list(q)).truncated).toBe(false);
  });

  it('upcoming (home) uses the same releasable-work filter as the calendar', async () => {
    await svc.upcoming(4);
    expect(prisma.chapter.findMany.mock.calls[0][0]).toMatchObject({ take: 4, where: { status: 'scheduled', work: { moderationStatus: 'visible', NOT: { project: { OR: expect.any(Array) } } } } });
  });

  it('rejects a bad, inverted or over-6-weeks window', async () => {
    await expect(svc.list({ from: 'x', to: 'y' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.list({ from: q.to, to: q.from })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.list({ from: q.from, to: '2027-02-01T00:00:00Z' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('scope=mine is the works in Ma liste of the viewer; nothing when signed out; genre/format filters apply (unknown format ignored)', async () => {
    expect((await svc.list({ ...q, scope: 'mine' })).items).toEqual([]);
    await svc.list({ ...q, scope: 'mine', genre: 'Shōnen,Seinen', format: 'Roman,Nope' }, 'me');
    expect(prisma.chapter.findMany.mock.calls[0][0].where.work).toMatchObject({
      watchlistedBy: { some: { accountId: 'me' } }, genre: { in: ['Shōnen', 'Seinen'] }, format: { in: ['Roman'] },
    });
  });

  it('returns the published contests overlapping the window, start falling back to publishedAt', async () => {
    const r = await svc.list(q);
    expect(r.contests).toEqual([{ id: 'k1', title: 'Encrage', startAt: '2026-12-10T00:00:00.000Z', endsAt: '2026-12-30T00:00:00.000Z' }]);
    expect(prisma.contest.findMany.mock.calls[0][0].where).toMatchObject({
      publishedAt: { not: null }, endsAt: { gte: new Date(q.from) },
      OR: [{ startAt: { lt: new Date(q.to) } }, { startAt: null, publishedAt: { lt: new Date(q.to) } }],
    });
  });

  it('follow is idempotent and 404s for a non-public work', async () => {
    await svc.follow('ao', 'me');
    expect(prisma.releaseFollow.createMany).toHaveBeenCalledWith({ data: [{ accountId: 'me', workId: 'w-1' }], skipDuplicates: true });
    expect(prisma.work.findFirst.mock.calls[0][0].where).toMatchObject({ slug: 'ao', moderationStatus: 'visible', publishedAt: { not: null } });
    prisma.work.findFirst.mockResolvedValue(null);
    await expect(svc.follow('ao', 'me')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.unfollow('ao', 'me')).rejects.toBeInstanceOf(NotFoundException);
  });
});
