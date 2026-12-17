// AD-8 — the rich text blocks of articles and contest texts, written to emit exactly the HTML the server
// sanitizer (apps/api/src/richtext/richtext.ts) keeps: a figure with its img and optional figcaption, an
// attachment `a[data-attachment]`, an EMPTY video `div[data-video-provider][data-video-id]`, and alignment
// as an `ep-align-*` class on p/h2/h3 (never an inline style, which the server strips).
import { Extension, Node } from '@tiptap/core';
import { RICH_ALIGN_CLASSES, VIDEO_ID_PATTERNS, VIDEO_PROVIDERS, type VideoProvider } from '@encre-et-plume/shared';

export type RichAlign = (typeof RICH_ALIGN_CLASSES)[number];

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    alignClass: { setAlign: (align: RichAlign | null) => ReturnType };
    figure: { insertFigure: (attrs: { src: string; alt: string; caption?: string }) => ReturnType };
    attachment: { insertAttachment: (attrs: { href: string; name: string; size: number }) => ReturnType };
    video: { insertVideo: (attrs: { provider: VideoProvider; id: string }) => ReturnType };
  }
}

/** The server's links (http, https, mailto, and a root-relative path like `/concours`, never `//host`): any other href
 *  would be dropped when saved. */
export const isAllowedHref = (url: string) => /^(https?:\/\/|mailto:)\S+$/i.test(url) || /^\/(?!\/)\S*$/.test(url);

const ALIGN_TYPES = ['paragraph', 'heading'];

/** `class="ep-align-*"` on paragraphs and headings. null = the default (left), written as no class. */
export const AlignClass = Extension.create({
  name: 'alignClass',
  addGlobalAttributes() {
    return [
      {
        types: ALIGN_TYPES,
        attributes: {
          align: {
            default: null,
            parseHTML: (el) => RICH_ALIGN_CLASSES.find((c) => el.classList.contains(c)) ?? null,
            renderHTML: (attrs) => (attrs.align ? { class: attrs.align } : {}),
          },
        },
      },
    ];
  },
  addCommands() {
    return {
      setAlign:
        (align) =>
        ({ commands }) =>
          ALIGN_TYPES.map((type) => commands.updateAttributes(type, { align })).some(Boolean),
    };
  },
});

/** An uploaded image: `<figure><img src alt><figcaption>…</figcaption></figure>` (no figcaption when empty). */
export const Figure = Node.create({
  name: 'figure',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      src: { default: '', rendered: false, parseHTML: (el) => el.querySelector('img')?.getAttribute('src') ?? '' },
      alt: { default: '', rendered: false, parseHTML: (el) => el.querySelector('img')?.getAttribute('alt') ?? '' },
      caption: { default: '', rendered: false, parseHTML: (el) => el.querySelector('figcaption')?.textContent ?? '' },
    };
  },
  parseHTML() {
    return [{ tag: 'figure', getAttrs: (el) => (el.querySelector('img[src]') ? null : false) }];
  },
  renderHTML({ node }) {
    const { src, alt, caption } = node.attrs as { src: string; alt: string; caption: string };
    const img = ['img', { src, alt }] as const;
    return caption ? ['figure', img, ['figcaption', caption]] : ['figure', img];
  },
  // The caption is visible text: the counter must see it as the server does.
  renderText: ({ node }) => node.attrs.caption as string,
  addCommands() {
    return { insertFigure: (attrs) => ({ commands }) => commands.insertContent({ type: this.name, attrs }) };
  },
});

/** A PDF or text file on the media CDN: `<a data-attachment data-name data-size href>name</a>`. */
export const Attachment = Node.create({
  name: 'attachment',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      href: { default: '', rendered: false },
      name: { default: '', rendered: false, parseHTML: (el) => el.getAttribute('data-name') ?? el.textContent ?? '' },
      size: { default: 0, rendered: false, parseHTML: (el) => Number(el.getAttribute('data-size')) || 0 },
    };
  },
  parseHTML() {
    // Above the Link mark's `a[href]` (default 50), or an attachment would load back as a plain link.
    return [{ tag: 'a[data-attachment]', priority: 60 }];
  },
  renderHTML({ node }) {
    const { href, name, size } = node.attrs as { href: string; name: string; size: number };
    return ['a', { 'data-attachment': '', 'data-name': name, 'data-size': String(size), href }, name];
  },
  renderText: ({ node }) => node.attrs.name as string,
  addCommands() {
    return { insertAttachment: (attrs) => ({ commands }) => commands.insertContent({ type: this.name, attrs }) };
  },
});

const isVideo = (provider: string, id: string): boolean =>
  (VIDEO_PROVIDERS as readonly string[]).includes(provider) && VIDEO_ID_PATTERNS[provider as VideoProvider].test(id);

/** A video link, stored as an empty provider + id block; the reader builds the player on click. */
export const Video = Node.create({
  name: 'video',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      provider: { default: 'youtube', rendered: false, parseHTML: (el) => el.getAttribute('data-video-provider') },
      id: { default: '', rendered: false, parseHTML: (el) => el.getAttribute('data-video-id') },
    };
  },
  parseHTML() {
    return [
      {
        tag: 'div[data-video-provider]',
        getAttrs: (el) => (isVideo(el.getAttribute('data-video-provider') ?? '', el.getAttribute('data-video-id') ?? '') ? null : false),
      },
    ];
  },
  renderHTML({ node }) {
    return ['div', { 'data-video-provider': node.attrs.provider as string, 'data-video-id': node.attrs.id as string }];
  },
  addCommands() {
    return { insertVideo: (attrs) => ({ commands }) => commands.insertContent({ type: this.name, attrs }) };
  },
});
