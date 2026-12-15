import { BadRequestException, NotFoundException } from '@nestjs/common';
import { FollowsService } from './follows.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { BlocksService } from '../blocks/blocks.service';

function build(over: { blocked?: boolean; creator?: unknown } = {}) {
  const prisma = {
    account: { findFirst: jest.fn().mockResolvedValue('creator' in over ? over.creator : { id: 'c1' }) },
    follow: {
      create: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      count: jest.fn().mockResolvedValue(2),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const blocks = { isBlockedPair: jest.fn().mockResolvedValue(over.blocked ?? false) };
  return { prisma, service: new FollowsService(prisma as unknown as PrismaService, blocks as unknown as BlocksService) };
}

describe('FollowsService.follow', () => {
  it('rejects following yourself', async () => {
    const { service, prisma } = build();
    await expect(service.follow('a', 'a')).rejects.toThrow(BadRequestException);
    expect(prisma.follow.create).not.toHaveBeenCalled();
  });

  it('404s an unknown creator and a blocked pair identically', async () => {
    await expect(build({ creator: null }).service.follow('a', 'c1')).rejects.toThrow(NotFoundException);
    await expect(build({ blocked: true }).service.follow('a', 'c1')).rejects.toThrow(NotFoundException);
  });

  it('creates the follow with the session account as follower', async () => {
    const { service, prisma } = build();
    await service.follow('a', 'c1');
    expect(prisma.follow.create).toHaveBeenCalledWith({ data: { followerId: 'a', creatorId: 'c1' } });
  });

  it('is idempotent: a duplicate (P2002) is a no-op success, other errors surface', async () => {
    const { service, prisma } = build();
    prisma.follow.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));
    await expect(service.follow('a', 'c1')).resolves.toBeUndefined();
    prisma.follow.create.mockRejectedValueOnce(new Error('boom'));
    await expect(service.follow('a', 'c1')).rejects.toThrow('boom');
  });
});

describe('FollowsService.unfollow', () => {
  it('deletes the pair and is a no-op success when not following', async () => {
    const { service, prisma } = build();
    await expect(service.unfollow('a', 'c1')).resolves.toBeUndefined();
    expect(prisma.follow.deleteMany).toHaveBeenCalledWith({ where: { followerId: 'a', creatorId: 'c1' } });
  });
});

describe('FollowsService.list / followerIds', () => {
  const row = (id: string) => ({ id, follower: { id: `acc-${id}`, displayName: `N${id}`, profileSlug: `s${id}`, avatar: null } });

  it('pages newest-first with a keyset cursor and reports count + isFollowing', async () => {
    const { service, prisma } = build();
    prisma.follow.findMany.mockResolvedValue([row('f3'), row('f2'), row('f1')]);
    const res = await service.list('c1', 'viewer', undefined, 2);
    expect(prisma.follow.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { id: 'desc' }, take: 3 }));
    expect(res.items.map((i) => i.id)).toEqual(['acc-f3', 'acc-f2']);
    expect(res.nextCursor).toBe('f2');
    expect(res.count).toBe(2);
    expect(res.isFollowing).toBe(true);
  });

  it('a visitor is never following and the last page has no cursor', async () => {
    const { service, prisma } = build();
    prisma.follow.findMany.mockResolvedValue([row('f1')]);
    const res = await service.list('c1', undefined, 'f9', 20);
    expect(res.isFollowing).toBe(false);
    expect(res.nextCursor).toBeNull();
    expect(prisma.follow.findMany.mock.calls[0][0].where.id).toEqual({ lt: 'f9' });
  });

  it('list 404s an unknown creator', async () => {
    await expect(build({ creator: null }).service.list('x', undefined)).rejects.toThrow(NotFoundException);
  });

  it('count, list and followerIds all exclude soft-deleted followers', async () => {
    const { service, prisma } = build();
    await service.countFollowers('c1');
    expect(prisma.follow.count).toHaveBeenCalledWith({ where: { creatorId: 'c1', follower: { deletedAt: null } } });
    await service.list('c1', undefined);
    expect(prisma.follow.findMany.mock.calls[0][0].where.follower).toEqual({ deletedAt: null });
    await service.followerIds('c1');
    expect(prisma.follow.findMany.mock.calls[1][0].where.follower).toEqual({ deletedAt: null });
  });

  it('clamps limit to 50 (and to at least 1)', async () => {
    const { service, prisma } = build();
    await service.list('c1', undefined, undefined, 500);
    expect(prisma.follow.findMany.mock.calls[0][0].take).toBe(51);
    await service.list('c1', undefined, undefined, -3);
    expect(prisma.follow.findMany.mock.calls[1][0].take).toBe(2);
  });

  it('followerIds returns the follower account ids for notification fan-out', async () => {
    const { service, prisma } = build();
    prisma.follow.findMany.mockResolvedValue([{ id: 'f2', followerId: 'a2' }, { id: 'f1', followerId: 'a1' }]);
    expect(await service.followerIds('c1', undefined, 5)).toEqual({ ids: ['a2', 'a1'], nextCursor: null });
  });
});
