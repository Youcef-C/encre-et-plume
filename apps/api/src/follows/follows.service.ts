import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { FollowersResponse } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { BlocksService } from '../blocks/blocks.service';

const MAX_LIMIT = 50;

function isP2002(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';
}

/**
 * PUB-4 follow graph. Seam for other modules: `followerIds()` pages a creator's follower account ids
 * (the publish-notification audience, PUB-1), `countFollowers()` feeds the profile counter. All of them
 * ignore soft-deleted followers, so the counter, the list and the audience agree.
 */
@Injectable()
export class FollowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blocks: BlocksService,
  ) {}

  async follow(followerId: string, creatorId: string): Promise<void> {
    if (followerId === creatorId) throw new BadRequestException('Vous ne pouvez pas vous suivre vous-même.');
    const creator = await this.prisma.account.findFirst({ where: { id: creatorId, deletedAt: null }, select: { id: true } });
    // MC-10: a blocked pair gets the same neutral 404 as an unknown member (no existence leak).
    if (!creator || (await this.blocks.isBlockedPair(followerId, creatorId))) {
      throw new NotFoundException('Ce membre est introuvable.');
    }
    try {
      await this.prisma.follow.create({ data: { followerId, creatorId } });
    } catch (e) {
      if (!isP2002(e)) throw e; // already following: idempotent no-op
    }
  }

  async unfollow(followerId: string, creatorId: string): Promise<void> {
    await this.prisma.follow.deleteMany({ where: { followerId, creatorId } }); // idempotent
  }

  countFollowers(creatorId: string): Promise<number> {
    return this.prisma.follow.count({ where: { creatorId, follower: { deletedAt: null } } });
  }

  async isFollowing(followerId: string, creatorId: string): Promise<boolean> {
    return (await this.prisma.follow.count({ where: { followerId, creatorId } })) > 0;
  }

  /** Follower account ids, newest first, keyset-paged on the follow id (UUIDv7 = time order). */
  async followerIds(creatorId: string, cursor?: string, take = MAX_LIMIT): Promise<{ ids: string[]; nextCursor: string | null }> {
    const rows = await this.prisma.follow.findMany({
      where: { creatorId, follower: { deletedAt: null }, ...(cursor ? { id: { lt: cursor } } : {}) },
      orderBy: { id: 'desc' },
      take: take + 1,
      select: { id: true, followerId: true },
    });
    const page = rows.slice(0, take);
    return { ids: page.map((r) => r.followerId), nextCursor: rows.length > take ? page[take - 1].id : null };
  }

  async list(creatorId: string, viewerId: string | undefined, cursor?: string, limit = 20): Promise<FollowersResponse> {
    const take = Math.min(Math.max(limit, 1), MAX_LIMIT);
    const creator = await this.prisma.account.findFirst({ where: { id: creatorId, deletedAt: null }, select: { id: true } });
    if (!creator) throw new NotFoundException('Ce membre est introuvable.');
    const rows = await this.prisma.follow.findMany({
      where: { creatorId, follower: { deletedAt: null }, ...(cursor ? { id: { lt: cursor } } : {}) },
      orderBy: { id: 'desc' },
      take: take + 1,
      select: { id: true, follower: { select: { id: true, displayName: true, profileSlug: true, avatar: true } } },
    });
    const page = rows.slice(0, take);
    const [count, isFollowing] = await Promise.all([
      this.countFollowers(creatorId),
      viewerId ? this.isFollowing(viewerId, creatorId) : Promise.resolve(false),
    ]);
    return {
      count,
      isFollowing,
      items: page.map((r) => ({ id: r.follower.id, name: r.follower.displayName, slug: r.follower.profileSlug, avatar: r.follower.avatar })),
      nextCursor: rows.length > take ? page[take - 1].id : null,
    };
  }
}
