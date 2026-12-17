import sanitizeHtml from 'sanitize-html';
import { RICH_ALIGN_CLASSES, VIDEO_ID_PATTERNS, VIDEO_PROVIDERS, type VideoProvider } from '@encre-et-plume/shared';

const ALIGN = [...RICH_ALIGN_CLASSES];
const ATTACHMENT_ATTRS = ['data-attachment', 'data-name', 'data-size'];

/** On the media CDN once the browser has resolved it (`..` and `%2e%2e` segments cannot step out of the prefix). '' = no CDN, nothing is. */
export function onMediaCdn(url: string | undefined, mediaBase: string): boolean {
  if (!mediaBase || !url) return false;
  try {
    return new URL(url).href.startsWith(mediaBase);
  } catch {
    return false;
  }
}

const isVideo = (a: Record<string, string>) => {
  const p = a['data-video-provider'] as VideoProvider;
  return VIDEO_PROVIDERS.includes(p) && VIDEO_ID_PATTERNS[p].test(a['data-video-id'] ?? '');
};

/**
 * AD-8: the ONE allowlist for article bodies and contest texts, applied on every write (and the preview), so what is
 * stored is what readers get. Images and attachments must live on the media CDN (`mediaBase`, the public prefix of
 * `S3StorageService.publicUrl`); a video is a provider + id block, checked here and always emptied (the reader builds
 * the player on click). A `div` without video attributes (pasted layout) is unwrapped, its content kept.
 */
export function sanitizeRichText(html: string, opts: { mediaBase: string }): string {
  const onCdn = (url: string | undefined) => onMediaCdn(url, opts.mediaBase);
  // Inside a video block nothing survives: one flag per open element, tracked on the parser's own open/close events.
  const open: boolean[] = [];
  let inVideo = 0;
  return sanitizeHtml(html, {
    allowedTags: ['p', 'br', 'h2', 'h3', 'ul', 'ol', 'li', 'blockquote', 'strong', 'em', 'u', 's', 'a', 'img', 'figure', 'figcaption', 'hr', 'code', 'pre', 'div'],
    allowedAttributes: {
      a: ['href', 'title', 'rel', ...ATTACHMENT_ATTRS],
      img: ['src', 'alt'],
      div: ['data-video-provider', 'data-video-id'],
      p: ['class'], h2: ['class'], h3: ['class'],
    },
    allowedClasses: { p: ALIGN, h2: ALIGN, h3: ALIGN },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: ['http', 'https'] },
    allowProtocolRelative: false,
    transformTags: {
      // Links leave the site: no opener, no referrer. Only a file on the CDN is an attachment.
      a: (tagName, attribs) => {
        const out: Record<string, string> = { ...attribs, rel: 'noopener noreferrer' };
        if (!onCdn(attribs['href'])) for (const k of ATTACHMENT_ATTRS) delete out[k];
        return { tagName, attribs: out };
      },
    },
    onOpenTag: (name, attribs) => {
      const video = name === 'div' && isVideo(attribs);
      open.push(video);
      if (video) inVideo++;
    },
    onCloseTag: () => {
      if (open.pop()) inVideo--;
    },
    textFilter: (text) => (inVideo ? '' : text),
    exclusiveFilter: (frame) => {
      if (inVideo) return true; // inside a video block (its own flag is already popped)
      if (frame.tag === 'img') return !onCdn(frame.attribs['src']);
      if (frame.tag === 'div') return frame.attribs['data-video-provider'] === undefined ? 'excludeTag' : !isVideo(frame.attribs);
      return false;
    },
  });
}

const BLOCK_END = /<\/(?:p|h2|h3|li|blockquote|figcaption|pre)>|<br\s*\/?>/gi;

/** The visible text. `sep` goes between blocks (for words); input is our own sanitized HTML, so a regex on its block ends is enough. */
function textOf(html: string, sep = ''): string {
  const text = sanitizeHtml(sep ? html.replace(BLOCK_END, `$&${sep}`) : html, { allowedTags: [], allowedAttributes: {} });
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

/** Visible characters, the unit of every rich-text limit. */
export function richTextLength(html: string): number {
  return textOf(html).length;
}

/** The card/feed teaser: the text, cut on a word boundary. */
export function richTextExcerpt(html: string, max = 200): string {
  const text = textOf(html, ' ');
  return text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, '')}…`;
}

/** « N min de lecture »: 200 words per minute, at least 1. */
export function richTextReadMinutes(html: string): number {
  const words = textOf(html, ' ').split(' ').filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}
