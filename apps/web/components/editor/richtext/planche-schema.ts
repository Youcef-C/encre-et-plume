// CS-4 — the structured planche→case document schema (D6). One editor document = one planche.
//   doc            → caseBlock+
//   caseBlock{no}  → caseDescription caseDialogue   (isolating: edits can't cross case boundaries)
//   caseDescription→ block+   (rich text; renders the italic "Description —" prefix via CSS)
//   caseDialogue   → block+   (rich text: RIN — « … »)
// caseBlock is `isolating` so Backspace/Enter at block edges can never merge two cases — the
// "structure preserved on edit" acceptance criterion becomes a schema guarantee, not app code.
import { Extension, Node } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Selection, type Transaction } from '@tiptap/pm/state';
import type { Editor, Extensions, JSONContent } from '@tiptap/react';
import { CommentHighlight } from './comment-highlight';
import { PaginationExtension } from './pagination';

/** Top-level document: a planche is an ordered list of cases. Replaces StarterKit's Document
 *  (disabled via buildRichTextExtensions({ ownDocument: true })). `caseBlock+` keeps at least one
 *  case so the editor always has a valid cursor position — a truly empty planche has no inline content
 *  to place the caret in. Item 19's remove control therefore works for any case when 2+ exist and is a
 *  no-op on the last one; a case-free document is Prose mode (which hides the case scaffolding). */
const PlancheDocument = Node.create({ name: 'doc', topNode: true, content: 'caseBlock+' });

const CaseDescription = Node.create({
  name: 'caseDescription',
  group: 'caseChild',
  content: 'block+',
  defining: true,
  parseHTML: () => [{ tag: 'div[data-case-description]' }],
  renderHTML: () => ['div', { 'data-case-description': '', class: 'ep-case-description' }, 0],
});

const CaseDialogue = Node.create({
  name: 'caseDialogue',
  group: 'caseChild',
  content: 'block+',
  defining: true,
  parseHTML: () => [{ tag: 'div[data-case-dialogue]' }],
  renderHTML: () => ['div', { 'data-case-dialogue': '', class: 'ep-case-dialogue' }, 0],
});

const CaseBlock = Node.create({
  name: 'caseBlock',
  content: 'caseDescription caseDialogue',
  isolating: true,
  addAttributes() {
    return {
      no: {
        default: 1,
        parseHTML: (el) => Number((el as HTMLElement).getAttribute('data-case-no')) || 1,
        renderHTML: (attrs) => ({ 'data-case-no': String(attrs.no) }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-case-block]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', { ...HTMLAttributes, 'data-case-block': '', class: 'ep-case-block' }, 0];
  },
  // Item 19 — a per-case "Supprimer la case" button, drawn as a NodeView so it sits inside each A4
  // sheet (contentEditable=false; the case fields stay editable in contentDOM). The TrashIcon SVG is
  // inlined (NodeViews are plain DOM, not React) to match the shared icon strokes.
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement('div');
      dom.className = 'ep-case-block';
      dom.setAttribute('data-case-block', '');
      dom.setAttribute('data-case-no', String(node.attrs.no));

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ep-case-remove';
      btn.setAttribute('contenteditable', 'false');
      btn.setAttribute('aria-label', `Supprimer la case ${node.attrs.no}`);
      btn.setAttribute('title', 'Supprimer la case');
      btn.innerHTML = TRASH_SVG;
      // mousedown (not click) + preventDefault keeps the editor selection stable before we delete.
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        // Read-only (no « Écriture », view-as): the server refuses the change, the local doc would diverge.
        if (!editor.isEditable || typeof getPos !== 'function') return;
        const pos = getPos();
        if (pos == null) return;
        const guard = editor.extensionManager.extensions.find((x) => x.name === 'emptyCaseEnter')?.options as CaseRemovalOptions | undefined;
        if (guard && shiftsAttachments(guard, editor.state.doc.nodeAt(pos)?.attrs.no)) return guard.onRemovalRefused(CASE_REMOVAL_REFUSED);
        removeCase(editor, pos);
      });

      const contentDOM = document.createElement('div');
      contentDOM.className = 'ep-case-content';
      contentDOM.setAttribute('data-case-no', String(node.attrs.no)); // feeds the "CASE N" CSS label

      // Item 24 — the case block IS the bordered A4 sheet (border/shadow are CSS on .ep-case-block): the
      // editable content lives DIRECTLY inside it, so text and caret are always visibly ON the page,
      // never on a background layer. There is no separate frame overlay to drift out of alignment. When
      // content grows past one page, pagination.ts (PaginationExtension) pushes the overflowing block
      // past a page-break gap via a widget-decoration spacer (styled as a page-break rule), and the
      // sheet simply grows taller — the ProseMirror doc / Yjs CRDT are never touched.
      dom.appendChild(btn);
      dom.appendChild(contentDOM);
      return {
        dom,
        contentDOM,
        // Ignore mutations outside the editable content (the delete button); pagination writes only
        // inline styles / widget decorations, which never mutate contentDOM structure.
        ignoreMutation: (m) => !contentDOM.contains(m.target as unknown as globalThis.Node),
      };
    };
  },
});

// TrashIcon (icons.tsx) inlined for the NodeView's plain-DOM delete button.
const TRASH_SVG =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<polyline points="4 6.5 20 6.5"/>' +
  '<path d="M8.5 6.5V4.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5v2"/>' +
  '<path d="M6 6.5l1 13a1.6 1.6 0 0 0 1.6 1.5h6.8a1.6 1.6 0 0 0 1.6-1.5l1-13"/>' +
  '<line x1="10" y1="10.5" x2="10" y2="17.5"/><line x1="14" y1="10.5" x2="14" y2="17.5"/></svg>';

/** Append a fresh empty case at the end of the planche and focus its description. */
export function appendCase(editor: Editor): void {
  const nextNo = editor.state.doc.childCount + 1;
  const pos = editor.state.doc.content.size;
  editor.chain().insertContentAt(pos, emptyCaseJson(nextNo)).focus(pos + 3).run();
}

/** Task 28 (owner) — « Shift+Enter » runs « ＋ Ajouter une case » in the case editor. Above StarterKit's
 *  HardBreak (priority 100) so its Shift+Enter line break never fires there. Cases mode only: the chapter
 *  scenario keeps the line break. */
export const AddCaseShortcut = Extension.create({
  name: 'addCaseShortcut',
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      'Shift-Enter': () => {
        appendCase(this.editor);
        return true;
      },
    };
  },
});

type CaseRemovalOptions = {
  /** The case numbers a comment or correction is filed on (live). */
  commentedCases: () => number[];
  /** Tells the person why the trash button removed nothing. */
  onRemovalRefused: (message: string) => void;
};

export const CASE_REMOVAL_REFUSED = 'Impossible de supprimer cette case : elle ou une case suivante a des commentaires ou des corrections.';

/** The one guard of both removal paths (Enter, the trash button). Comments and corrections point at a case
 *  by NUMBER and nothing rewrites it on a renumber, so removing case `no` would slide its own and every later
 *  case's onto the wrong case. Open-ended (`>=`): numbers can have gaps after concurrent removals.
 *  ponytail: number-keyed, refuses rather than remaps; stable case ids on the comment are the real cure. */
function shiftsAttachments(options: CaseRemovalOptions, no: number): boolean {
  return options.commentedCases().some((c) => c >= no);
}

/** Task 28b (owner) — plain Enter in an EMPTY case that is not the first removes it (removeCase: caret at
 *  the end of the previous case, renumbered, one undoable change). A case with text, the first case, or a
 *  removal `shiftsAttachments` refuses keeps Enter's usual line split. Cases mode only. Its options also
 *  hold the trash button's guard (the CaseBlock NodeView reads them). */
export const EmptyCaseEnter = Extension.create<CaseRemovalOptions>({
  name: 'emptyCaseEnter',
  priority: 1000,
  addOptions() {
    return { commentedCases: () => [], onRemovalRefused: () => {} };
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { selection } = this.editor.state;
        const { $from } = selection;
        if (!selection.empty || $from.depth < 1 || $from.index(0) === 0) return false;
        const node = $from.node(1);
        if (node.type.name !== 'caseBlock' || !isEmptyCase(node)) return false;
        if (shiftsAttachments(this.options, node.attrs.no as number)) return false;
        removeCase(this.editor, $from.before(1));
        return true;
      },
    };
  },
});

/** Only empty lines in its fields: nothing typed, only the placeholders show. */
function isEmptyCase(node: PMNode): boolean {
  let empty = true;
  node.descendants((child) => {
    if (child.type.name === 'caseDescription' || child.type.name === 'caseDialogue') return true;
    if (!child.isTextblock || child.content.size > 0) empty = false;
    return false;
  });
  return empty;
}

/** Item 19 — remove the caseBlock at `pos`, then renumber the survivors 1..N so the "CASE N" labels
 *  and comment anchors stay contiguous (and appendCase's next-number is never a collision). One
 *  transaction (task 28b): a single undo step and a single collaborative change. */
export function removeCase(editor: Editor, pos: number): void {
  if (editor.state.doc.childCount <= 1) return; // keep at least one case (schema: caseBlock+)
  const node = editor.state.doc.nodeAt(pos);
  if (!node || node.type.name !== 'caseBlock') return;
  const tr = editor.state.tr.delete(pos, pos + node.nodeSize);
  // Land the caret in the nearest text before the removed case so focus/scroll stay put.
  const near = Selection.findFrom(tr.doc.resolve(Math.min(pos, tr.doc.content.size)), -1, true);
  if (near) tr.setSelection(near);
  renumberIn(tr);
  editor.view.dispatch(tr);
}

/** Set each caseBlock's `no` to its 1-based position. */
export function renumberCases(editor: Editor): void {
  const tr = renumberIn(editor.state.tr);
  if (tr.docChanged) editor.view.dispatch(tr);
}

function renumberIn(tr: Transaction): Transaction {
  let i = 0;
  // Attribute steps keep every size, so the offsets of the doc being walked stay valid.
  tr.doc.forEach((child, offset) => {
    if (child.type.name === 'caseBlock') {
      i += 1;
      if (child.attrs.no !== i) tr.setNodeAttribute(offset, 'no', i);
    }
  });
  return tr;
}

// Item 25 — Backspace at the start of an EMPTY case-field line would default-`joinBackward`, flinging
// the caret into the previous field/case and scrolling the view up (users hit it while "erasing" the
// Dialogue… placeholder at the bottom of a page). There's nothing to delete there, so consume the key:
// the caret and scroll position stay put. Only fires on the first empty line of a case field.
const CaseFieldGuard = Extension.create({
  name: 'caseFieldGuard',
  addKeyboardShortcuts() {
    return {
      Backspace: () => {
        const { $from, empty } = this.editor.state.selection;
        if (!empty || $from.parentOffset !== 0) return false;
        if ($from.parent.type.name !== 'paragraph' || $from.parent.content.size !== 0) return false;
        const fieldDepth = $from.depth - 1;
        if (fieldDepth < 0) return false;
        const fieldName = $from.node(fieldDepth).type.name;
        if (fieldName !== 'caseDescription' && fieldName !== 'caseDialogue') return false;
        return $from.index(fieldDepth) === 0; // first (empty) line of the field → keep caret put
      },
    };
  },
});

/** Case-block schema extensions layered on top of the shared rich-text core. */
export const plancheExtensions: Extensions = [PlancheDocument, CaseBlock, CaseDescription, CaseDialogue, CaseFieldGuard, CommentHighlight, PaginationExtension];

/** Item 6 — per-field placeholder: an empty case description shows "Description…", an empty dialogue
 *  shows "Dialogue…", so the field's purpose persists when it's blank.
 *
 *  Item 18 — the label decorates ONLY the field's FIRST block while the whole field is still empty.
 *  The Placeholder extension (includeChildren:true) decorates every empty textblock, so without this
 *  guard pressing Enter — which adds empty paragraphs — repainted "Dialogue…" on every new empty line
 *  ("written again and again"). Returning '' leaves those extra lines blank (decoration only, never
 *  serialized into the doc/Yjs). */
export function casePlaceholder({ editor, pos, prose }: { editor: Editor; pos: number; prose?: boolean }): string {
  // Item 26 — in prose mode the case scaffolding is hidden and the doc reads as one plain body: no
  // Description/Dialogue labels at all.
  if (prose) return '';
  const doc = editor.state.doc;
  const $pos = doc.resolve(Math.min(Math.max(pos, 0), doc.content.size));
  for (let d = $pos.depth; d >= 0; d--) {
    const node = $pos.node(d);
    const name = node.type.name;
    if (name === 'caseDescription' || name === 'caseDialogue') {
      // Items 18 & 23 — the label decorates ONLY the field's first block, and ONLY while the whole
      // field is genuinely empty; a field WITH text (even in another line) shows no ghost label.
      if (node.textContent.length > 0) return '';
      if ($pos.index(d) !== 0) return ''; // a later empty line in the field → blank, not a repeat
      return name === 'caseDescription' ? 'Description…' : 'Dialogue…';
    }
  }
  return 'Écrivez votre scénario…';
}

/** A single empty case (used to seed a blank scenario and by addCase). */
export function emptyCaseJson(no: number): JSONContent {
  return {
    type: 'caseBlock',
    attrs: { no },
    content: [
      { type: 'caseDescription', content: [{ type: 'paragraph' }] },
      { type: 'caseDialogue', content: [{ type: 'paragraph' }] },
    ],
  };
}

/** A blank one-case planche — the starting document for a brand-new scenario. */
export function blankPlancheDoc(): JSONContent {
  return { type: 'doc', content: [emptyCaseJson(1)] };
}
