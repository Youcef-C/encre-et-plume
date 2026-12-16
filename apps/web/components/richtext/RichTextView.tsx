'use client';

// AD-8 — the reader of rich text (articles, contest description and rules). The HTML is the server's sanitized
// allowlist, the only HTML injected here. Its two dynamic blocks are mounted into the stored markup by portals:
// a video block becomes a click-to-load placeholder (RGPD: no request to the provider before the click), an
// attachment becomes a file block (name, size, « Télécharger »).
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { VIDEO_ID_PATTERNS, VIDEO_PROVIDERS, videoEmbedUrl, type VideoProvider } from '@encre-et-plume/shared';
import { formatBytes } from '../../lib/format';
import { DownloadIcon, FileTextIcon, VideoIcon } from '../icons';
import '../news/news.css';

const PROVIDER_LABEL: Record<VideoProvider, string> = { youtube: 'YouTube', vimeo: 'Vimeo', dailymotion: 'Dailymotion' };
const SLOTS = 'div[data-video-provider], a[data-attachment]';

function VideoFacade({ provider, id }: { provider: VideoProvider; id: string }) {
  const [playing, setPlaying] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (playing) frame.current?.focus(); // the button the keyboard was on is gone
  }, [playing]);
  const name = PROVIDER_LABEL[provider];
  return (
    <div className="ep-video">
      {playing ? (
        <iframe ref={frame} src={videoEmbedUrl(provider, id, { autoplay: true })} title={`Vidéo ${name}`} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen />
      ) : (
        <button type="button" className="ep-btn-dark" onClick={() => setPlaying(true)} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 44, padding: '0 16px', fontSize: 14 }}>
          <VideoIcon size={20} />
          {`Lire la vidéo sur ${name}`}
        </button>
      )}
    </div>
  );
}

/** What goes into a stored block: the video's player (only for a provider and id the server would keep), or a file's details. */
function slotContent(el: HTMLElement) {
  if (el.tagName === 'A') {
    const size = Number(el.dataset['size']);
    return (
      <>
        <FileTextIcon size={20} className="ep-attach-icon" />
        {size > 0 && <span className="ep-attach-size">{formatBytes(size)}</span>}
        <span className="ep-attach-dl">
          <DownloadIcon size={16} />
          Télécharger
        </span>
      </>
    );
  }
  const provider = el.dataset['videoProvider'] as VideoProvider;
  const id = el.dataset['videoId'] ?? '';
  return VIDEO_PROVIDERS.includes(provider) && VIDEO_ID_PATTERNS[provider].test(id) ? <VideoFacade provider={provider} id={id} /> : null;
}

export default function RichTextView({ html }: { html: string }) {
  const root = useRef<HTMLDivElement>(null);
  const [slots, setSlots] = useState<HTMLElement[]>([]);
  // ponytail: portals into the injected markup rather than an HTML-to-React parser (none installed); React never
  // reconciles the injected children, and a new `html` swaps the slots for the fresh nodes.
  useEffect(() => setSlots([...(root.current?.querySelectorAll<HTMLElement>(SLOTS) ?? [])]), [html]);
  // The same object while `html` holds: React 19 rewrites innerHTML whenever this prop changes identity, which
  // would detach the slots the portals live in.
  const inner = useMemo(() => ({ __html: html }), [html]);
  return (
    <>
      <div ref={root} className="ep-news-body" dangerouslySetInnerHTML={inner} />
      {slots.map((el, i) => createPortal(slotContent(el), el, String(i)))}
    </>
  );
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };

/** The visible text of the sanitized HTML on one line (a teaser), for places that show no markup. */
export function richTextPlain(html: string): string {
  return html
    .replace(/<\/(p|h2|h3|li|blockquote|figcaption|pre)>|<br\s*\/?>/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ENTITIES[e]!)
    .replace(/\s+/g, ' ')
    .trim();
}
