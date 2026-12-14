/** PUB-5: what can be shared, and the public metadata GET /share/:targetType/:targetId returns. */
export const SHARE_TARGET_TYPES = ['work', 'illustration', 'chapter'] as const;
export type ShareTargetType = (typeof SHARE_TARGET_TYPES)[number];

export interface ShareMeta {
  url: string;
  title: string;
  description: string;
  imageUrl: string | null;
}

/** PUB-5: the normalized reference a DM share stores on a message. */
export interface ShareRef {
  targetType: ShareTargetType;
  targetId: string;
}

/** PUB-5: the preview card a message renders (title + thumbnail, links to the target). */
export interface ShareCard extends ShareRef {
  title: string;
  url: string;
  imageUrl: string | null;
}
