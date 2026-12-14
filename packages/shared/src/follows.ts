// PUB-4: follow a creator (one-way, unlike a MC-8 connection).

export interface FollowRequest {
  creatorId: string;
}

export interface FollowerDto {
  id: string; // Account id
  name: string;
  slug: string;
  avatar: string | null;
}

/** GET /creators/{id}/followers: count + viewer flag + one page of followers (newest first). */
export interface FollowersResponse {
  count: number;
  isFollowing: boolean; // false for a visitor
  items: FollowerDto[];
  nextCursor: string | null;
}
