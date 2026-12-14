/** PUB-5: what can be shared, and the public metadata GET /share/:targetType/:targetId returns. */
export const SHARE_TARGET_TYPES = ['work', 'illustration', 'chapter'] as const;
export type ShareTargetType = (typeof SHARE_TARGET_TYPES)[number];

export interface ShareMeta {
  url: string;
  title: string;
  description: string;
  imageUrl: string | null;
}
