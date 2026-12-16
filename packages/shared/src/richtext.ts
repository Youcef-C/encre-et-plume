// AD-8 rich text (articles, contest description and rules): stored as sanitized HTML. The server sanitizer
// lives in apps/api/src/richtext; the editor (web) and the sanitizer agree on the values below.

/** Embedded videos are links to these providers only, stored as a provider + id block, never an iframe. */
export const VIDEO_PROVIDERS = ['youtube', 'vimeo', 'dailymotion'] as const;
export type VideoProvider = (typeof VIDEO_PROVIDERS)[number];

export const VIDEO_ID_PATTERNS: Record<VideoProvider, RegExp> = {
  youtube: /^[A-Za-z0-9_-]{11}$/,
  vimeo: /^\d{6,12}$/,
  dailymotion: /^[A-Za-z0-9]{5,12}$/,
};

/** Visible-text limits (counted on the server from the sanitized HTML) and the stored-HTML caps. Article text: `ARTICLE_BODY_MAX`. */
export const ARTICLE_BODY_HTML_MAX = 200_000;
export const CONTEST_DESCRIPTION_MAX = 4_000;
export const CONTEST_DESCRIPTION_HTML_MAX = 16_000;
export const CONTEST_RULES_MAX = 8_000;
export const CONTEST_RULES_HTML_MAX = 32_000;

/** Alignment is a class on `p` / `h2` / `h3`, never an inline style. */
export const RICH_ALIGN_CLASSES = ['ep-align-left', 'ep-align-center', 'ep-align-right', 'ep-align-justify'] as const;

/** The provider and id of a YouTube, Vimeo or Dailymotion link (extra query parts ignored), or null for anything else. */
export function parseVideoUrl(url: string): { provider: VideoProvider; id: string } | null {
  // ponytail: a regex, not `URL`: shared compiles against the bare ES lib (no DOM, no Node types). The host is
  // compared whole, so `youtube.com@evil.example` or `evil.example/?u=youtube.com` never match.
  const m = /^(?:https?:\/\/)?([^/?#\s]+)(\/[^?#\s]*)?(\?[^#\s]*)?(?:#\S*)?$/i.exec(url.trim());
  if (!m) return null;
  const [, rawHost = '', path = '', query = ''] = m;
  const host = rawHost.toLowerCase().replace(/^(www|m)\./, '');
  const [first, second] = path.split('/').filter(Boolean);
  const hit: [VideoProvider, string | undefined] | null =
    host === 'youtube.com' ? ['youtube', first === 'watch' ? /[?&]v=([^&]*)/.exec(query)?.[1] : first === 'shorts' ? second : undefined]
    : host === 'youtu.be' ? ['youtube', first]
    : host === 'vimeo.com' ? ['vimeo', first]
    : host === 'dailymotion.com' ? ['dailymotion', first === 'video' ? second : undefined]
    : host === 'dai.ly' ? ['dailymotion', first]
    : null;
  if (!hit || !hit[1] || !VIDEO_ID_PATTERNS[hit[0]].test(hit[1])) return null;
  return { provider: hit[0], id: hit[1] };
}

/** The provider's privacy-friendly player, loaded only after the reader clicks; `autoplay` starts it at once, so that click is the only one. */
export function videoEmbedUrl(p: VideoProvider, id: string, { autoplay = false }: { autoplay?: boolean } = {}): string {
  if (p === 'vimeo') return `https://player.vimeo.com/video/${id}?dnt=1${autoplay ? '&autoplay=1' : ''}`;
  const play = autoplay ? '?autoplay=1' : '';
  if (p === 'youtube') return `https://www.youtube-nocookie.com/embed/${id}${play}`;
  return `https://www.dailymotion.com/embed/video/${id}${play}`;
}
