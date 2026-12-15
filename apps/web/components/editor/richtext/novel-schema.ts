// Studio 6A « Éditeur · romans » — the two schema pieces a novel manuscript adds on top of the planche
// schema it shares with the chapter scenario: « Pc » (petites capitales, a mark) and the « Illustration
// d'appui » block placed after a paragraph. Loaded only by the novel editor.
import { Extension, Mark, Node } from '@tiptap/core';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/react';

export const SmallCaps = Mark.create({
  name: 'smallCaps',
  parseHTML: () => [{ tag: 'span[data-small-caps]' }, { style: 'font-variant=small-caps' }],
  renderHTML: () => ['span', { 'data-small-caps': '', style: 'font-variant: small-caps' }, 0],
});

export interface IllustrationAttrs {
  /** The project file (Fichiers) it shows; null = asked for, not provided yet (« Demander une illustration »). */
  assetId: string | null;
  title: string | null;
  credit: string | null;
}

/** The DOM event the « Remplacer / Choisir » button raises; the editor screen opens its picker on it. */
export const ILLUSTRATION_PICK_EVENT = 'ep:illustration-pick';

const caption = (a: IllustrationAttrs): string[] =>
  a.assetId
    ? [a.title ? `« ${a.title} »` : null, a.credit, 'placée après ce paragraphe'].filter((x): x is string => !!x)
    : ['À fournir', 'placée après ce paragraphe'];

// ponytail: the block shows the hatch placeholder, not the file's thumbnail — project files are served
// through short-lived signed URLs, which must never be frozen into the document. Resolve by assetId at
// render time if the picture is ever needed here.
export const Illustration = Node.create({
  name: 'illustration',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      assetId: { default: null, parseHTML: (el) => (el as HTMLElement).getAttribute('data-asset-id') || null },
      title: { default: null, parseHTML: (el) => (el as HTMLElement).getAttribute('data-title') || null },
      credit: { default: null, parseHTML: (el) => (el as HTMLElement).getAttribute('data-credit') || null },
    };
  },
  parseHTML: () => [{ tag: 'figure[data-illustration]' }],
  renderHTML({ node }) {
    const a = node.attrs as IllustrationAttrs;
    return [
      'figure',
      { 'data-illustration': '', 'data-asset-id': a.assetId ?? '', 'data-title': a.title ?? '', 'data-credit': a.credit ?? '' },
      ['figcaption', {}, `Illustration d'appui : ${caption(a).join(', ')}`],
    ];
  },
  addNodeView() {
    return ({ node, getPos }) => {
      const dom = document.createElement('div');
      dom.className = 'ep-illus';
      dom.setAttribute('contenteditable', 'false');
      const thumb = document.createElement('span');
      thumb.className = 'ep-illus-thumb';
      thumb.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      text.className = 'ep-illus-text';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ep-btn-secondary ep-illus-btn';
      btn.addEventListener('mousedown', (e) => e.preventDefault()); // keep the editor selection
      btn.addEventListener('click', () => {
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos != null) dom.dispatchEvent(new CustomEvent(ILLUSTRATION_PICK_EVENT, { bubbles: true, detail: { pos } }));
      });
      const render = (attrs: IllustrationAttrs) => {
        text.replaceChildren();
        const head = document.createElement('b');
        head.textContent = "Illustration d'appui";
        // The <Parts> markup (.ep-parts), built by hand: a node view is plain DOM, not React.
        const parts = document.createElement('span');
        parts.className = 'ep-parts';
        caption(attrs).forEach((t, i) => {
          const part = document.createElement('span');
          part.textContent = t;
          parts.append(...(i ? [' ', part] : [part]));
        });
        text.append(head, parts);
        btn.textContent = attrs.assetId ? 'Remplacer' : 'Choisir';
      };
      render(node.attrs as IllustrationAttrs);
      dom.append(thumb, text, btn);
      return {
        dom,
        update: (next) => {
          if (next.type.name !== 'illustration') return false;
          render(next.attrs as IllustrationAttrs);
          return true;
        },
        stopEvent: (e) => e.target === btn,
        ignoreMutation: () => true,
      };
    };
  },
});

/** A manuscript is ONE text. The shared planche schema gives every case block a second field (the
 *  dialogue, hidden for a novel by romans.css); the caret is never left in it — a click or an arrow key
 *  that lands there is moved back to the end of the text field. */
export const SingleField = Extension.create({
  name: 'novelSingleField',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction: (_trs, _old, state) => {
          const { $from } = state.selection;
          for (let d = $from.depth; d > 1; d--) {
            if ($from.node(d).type.name !== 'caseDialogue') continue;
            const blockPos = $from.before(d - 1);
            const text = state.doc.nodeAt(blockPos)?.firstChild;
            if (!text) return null;
            return state.tr.setSelection(TextSelection.near(state.doc.resolve(blockPos + text.nodeSize), -1));
          }
          return null;
        },
      }),
    ];
  },
});

export const novelExtensions = [SmallCaps, Illustration, SingleField];

/** Insert an illustration block right AFTER the paragraph holding the caret (« placée après ce paragraphe »). */
export function insertIllustration(editor: Editor, attrs: IllustrationAttrs): void {
  const { $from } = editor.state.selection;
  let pos = editor.state.doc.content.size;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).isTextblock) {
      pos = $from.after(d);
      break;
    }
  }
  editor.chain().focus().insertContentAt(pos, { type: 'illustration', attrs }).run();
}

/** « Remplacer »: repoint the block at `pos` to another file. */
export function replaceIllustration(editor: Editor, pos: number, attrs: IllustrationAttrs): void {
  editor
    .chain()
    .command(({ tr }) => {
      tr.setNodeMarkup(pos, undefined, attrs);
      return true;
    })
    .run();
}
