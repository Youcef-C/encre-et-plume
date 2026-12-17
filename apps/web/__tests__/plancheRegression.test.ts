import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { Editor } from '@tiptap/core';
import Collaboration from '@tiptap/extension-collaboration';
import { yUndoPluginKey } from '@tiptap/y-tiptap';
import { buildRichTextExtensions } from '../components/editor/richtext/core';
import {
  plancheExtensions,
  blankPlancheDoc,
  casePlaceholder,
  appendCase,
  removeCase,
  emptyCaseJson,
  AddCaseShortcut,
  EmptyCaseEnter,
  CASE_REMOVAL_REFUSED,
} from '../components/editor/richtext/planche-schema';

// Item 18 regression — the per-field placeholder ("Description…" / "Dialogue…") must be a
// ProseMirror decoration ONLY. It must never be serialized into getJSON()/getHTML() nor into the
// Yjs document, and must not accumulate across a "page switch" (fresh editor seeded, serialized,
// re-seeded from the previous serialization, as the app does over the WS/DB round-trip).

function makeEditor(ydoc: Y.Doc): Editor {
  return new Editor({
    extensions: [
      ...buildRichTextExtensions({ collab: true, ownDocument: true, placeholder: casePlaceholder }),
      ...plancheExtensions,
      Collaboration.configure({ document: ydoc }),
    ],
  });
}

const PLACEHOLDERS = ['Description…', 'Dialogue…', 'Écrivez votre scénario…'];

function assertNoPlaceholder(editor: Editor) {
  const json = JSON.stringify(editor.getJSON());
  const html = editor.getHTML();
  for (const ph of PLACEHOLDERS) {
    expect(json).not.toContain(ph);
    expect(html).not.toContain(ph);
  }
}

describe('planche placeholder is never persisted (item 18)', () => {
  it('a freshly-seeded blank planche has no placeholder text in doc/Yjs', () => {
    const ydoc = new Y.Doc();
    const editor = makeEditor(ydoc);
    editor.commands.setContent(blankPlancheDoc(), { emitUpdate: false });
    assertNoPlaceholder(editor);
    // The Yjs fragment itself must not carry the placeholder text either.
    expect(ydoc.getXmlFragment('default').toString()).not.toContain('Description…');
    editor.destroy();
  });

  it('does not accumulate placeholder text across simulated page switches', () => {
    // Page 1: fresh editor + ydoc, seed blank, edit nothing (leave fields empty → placeholders show).
    const doc1 = new Y.Doc();
    const ed1 = makeEditor(doc1);
    ed1.commands.setContent(blankPlancheDoc(), { emitUpdate: false });
    const json1 = ed1.getJSON();
    assertNoPlaceholder(ed1);
    ed1.destroy();

    // Page switch → back: a fresh editor/ydoc seeded from page 1's saved JSON (the DB projection).
    for (let i = 0; i < 3; i++) {
      const doc = new Y.Doc();
      const ed = makeEditor(doc);
      ed.commands.setContent(json1, { emitUpdate: false });
      assertNoPlaceholder(ed);
      ed.destroy();
    }
  });

  it('keeps placeholder out of content after typing then clearing a field', () => {
    const ydoc = new Y.Doc();
    const editor = makeEditor(ydoc);
    editor.commands.setContent(blankPlancheDoc(), { emitUpdate: false });
    editor.commands.insertContent('Salut');
    editor.commands.selectAll();
    editor.commands.deleteSelection();
    assertNoPlaceholder(editor);
    editor.destroy();
  });

  it('labels only the first empty line of a field, not every one (item 18)', () => {
    const ydoc = new Y.Doc();
    const editor = makeEditor(ydoc);
    // A description field with THREE empty paragraphs (as pressing Enter twice would produce).
    editor.commands.setContent(
      {
        type: 'doc',
        content: [
          {
            type: 'caseBlock',
            attrs: { no: 1 },
            content: [
              { type: 'caseDescription', content: [{ type: 'paragraph' }, { type: 'paragraph' }, { type: 'paragraph' }] },
              { type: 'caseDialogue', content: [{ type: 'paragraph' }] },
            ],
          },
        ],
      },
      { emitUpdate: false },
    );
    const labels = new Set<string>();
    let descEmpties = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'paragraph' || node.content.size !== 0) return;
      const $pos = editor.state.doc.resolve(pos);
      const inDescription = $pos.node($pos.depth).type.name === 'caseDescription';
      if (!inDescription) return;
      descEmpties += 1;
      const ph = casePlaceholder({ editor, pos });
      if (ph) labels.add(`${pos}:${ph}`);
    });
    expect(descEmpties).toBe(3); // three empty lines in the field
    expect([...labels]).toEqual([...labels].filter((l) => l.endsWith('Description…')));
    expect(labels.size).toBe(1); // …only the first is labelled
    assertNoPlaceholder(editor);
    editor.destroy();
  });

  it('shows no "Dialogue…" placeholder once the dialogue field has text (item 23)', () => {
    const ydoc = new Y.Doc();
    const editor = makeEditor(ydoc);
    editor.commands.setContent(
      {
        type: 'doc',
        content: [
          {
            type: 'caseBlock',
            attrs: { no: 1 },
            content: [
              { type: 'caseDescription', content: [{ type: 'paragraph' }] },
              // dialogue has text in line 1 and an empty line 2.
              { type: 'caseDialogue', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bonjour' }] }, { type: 'paragraph' }] },
            ],
          },
        ],
      },
      { emitUpdate: false },
    );
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'paragraph') return;
      const $pos = editor.state.doc.resolve(pos);
      if ($pos.node($pos.depth).type.name !== 'caseDialogue') return;
      // No line of a dialogue field that already contains text may resolve to a label.
      expect(casePlaceholder({ editor, pos })).toBe('');
    });
    assertNoPlaceholder(editor);
    editor.destroy();
  });

  it('Backspace at the start of an empty case field keeps the caret put (item 25)', () => {
    const ydoc = new Y.Doc();
    const editor = makeEditor(ydoc);
    editor.commands.setContent(blankPlancheDoc(), { emitUpdate: false });
    // Move the caret into the empty dialogue field's first (empty) line.
    let dlgStart = -1;
    editor.state.doc.descendants((node, pos) => {
      if (dlgStart >= 0) return false;
      if (node.type.name === 'paragraph') {
        const $p = editor.state.doc.resolve(pos);
        if ($p.node($p.depth).type.name === 'caseDialogue') dlgStart = pos + 1;
      }
      return true;
    });
    editor.commands.setTextSelection(dlgStart);
    const before = editor.state.selection.from;
    const beforeChildCount = editor.state.doc.childCount;
    // Run the Backspace key through ProseMirror's handleKeyDown chain; the guard consumes it (returns
    // true) so no joinBackward fires → selection + structure unchanged.
    const event = new KeyboardEvent('keydown', { key: 'Backspace' });
    const handled = editor.view.someProp('handleKeyDown', (f) => f(editor.view, event));
    expect(handled).toBe(true);
    expect(editor.state.selection.from).toBe(before);
    expect(editor.state.doc.childCount).toBe(beforeChildCount);
    editor.destroy();
  });

  it('prose mode shows no case placeholders and never persists them (item 26)', () => {
    const ydoc = new Y.Doc();
    const editor = makeEditor(ydoc);
    editor.commands.setContent(blankPlancheDoc(), { emitUpdate: false });
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph') expect(casePlaceholder({ editor, pos, prose: true })).toBe('');
    });
    assertNoPlaceholder(editor);
    editor.destroy();
  });
});

describe('removeCase / renumberCases (item 19)', () => {
  const nosOf = (ed: Editor): number[] => {
    const out: number[] = [];
    ed.state.doc.forEach((c) => c.type.name === 'caseBlock' && out.push(c.attrs.no as number));
    return out;
  };
  const posOfCase = (ed: Editor, n: number): number => {
    let pos = -1;
    let seen = 0;
    ed.state.doc.forEach((node, offset) => {
      if (node.type.name === 'caseBlock') {
        seen += 1;
        if (seen === n) pos = offset;
      }
    });
    return pos;
  };

  it('removes a case and renumbers survivors 1..N; keeps at least one case', () => {
    const ydoc = new Y.Doc();
    const editor = makeEditor(ydoc);
    editor.commands.setContent(
      { type: 'doc', content: [emptyCaseJson(1), emptyCaseJson(2), emptyCaseJson(3)] },
      { emitUpdate: false },
    );
    expect(editor.state.doc.childCount).toBe(3);

    removeCase(editor, posOfCase(editor, 2)); // remove the middle case
    expect(editor.state.doc.childCount).toBe(2);
    expect(nosOf(editor)).toEqual([1, 2]); // renumbered contiguously

    // appendCase after a removal never collides on `no`.
    appendCase(editor);
    expect(nosOf(editor)).toEqual([1, 2, 3]);

    // Removing down toward the last case leaves a valid 1-case doc; the last is a no-op.
    removeCase(editor, posOfCase(editor, 3));
    removeCase(editor, posOfCase(editor, 2));
    expect(editor.state.doc.childCount).toBe(1);
    removeCase(editor, posOfCase(editor, 1)); // can't remove the only case
    expect(editor.state.doc.childCount).toBe(1);
    editor.destroy();
  });
});

// Task 28 (owner) — « Shift+Enter » is the shortcut for « Ajouter une case » in the case editor: it runs
// appendCase (a new last case, caret in its description) and never inserts StarterKit's hard break.
describe('Shift+Enter adds a case (task 28)', () => {
  it('appends a case, puts the caret in it, and inserts no line break', () => {
    const editor = new Editor({
      extensions: [
        ...buildRichTextExtensions({ collab: true, ownDocument: true, placeholder: casePlaceholder }),
        ...plancheExtensions,
        AddCaseShortcut,
        Collaboration.configure({ document: new Y.Doc() }),
      ],
    });
    editor.commands.setContent(blankPlancheDoc(), { emitUpdate: false });
    editor.commands.setTextSelection(3); // inside CASE 1's description
    const event = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true });
    expect(editor.view.someProp('handleKeyDown', (f) => f(editor.view, event))).toBe(true);

    expect(editor.state.doc.childCount).toBe(2);
    const $caret = editor.state.selection.$from;
    expect($caret.node(1).type.name).toBe('caseBlock');
    expect($caret.node(1).attrs.no).toBe(2);
    expect($caret.node(2).type.name).toBe('caseDescription');
    expect(JSON.stringify(editor.getJSON())).not.toContain('hardBreak');
    editor.destroy();
  });
});

// Task 28b (owner) — « Return in an empty case which is not the first deletes it »: through removeCase (one
// transaction, renumbered, undoable), caret at the end of the previous case. A first case, a case with text,
// or a case something is attached to (a comment or correction) keeps Enter's usual line split.
describe('Enter in an empty case removes it (task 28b)', () => {
  const textCase = (no: number, description: string, dialogue: string) => ({
    type: 'caseBlock',
    attrs: { no },
    content: [
      { type: 'caseDescription', content: [{ type: 'paragraph', content: [{ type: 'text', text: description }] }] },
      { type: 'caseDialogue', content: [{ type: 'paragraph', content: [{ type: 'text', text: dialogue }] }] },
    ],
  });
  /** `commented`: the case numbers a comment or correction is filed on. */
  const make = (cases: unknown[], commented: number[] = [], onRemovalRefused: (message: string) => void = () => {}) => {
    const editor = new Editor({
      extensions: [
        ...buildRichTextExtensions({ collab: true, ownDocument: true, placeholder: casePlaceholder }),
        ...plancheExtensions,
        EmptyCaseEnter.configure({ commentedCases: () => commented, onRemovalRefused }),
        Collaboration.configure({ document: new Y.Doc() }),
      ],
    });
    editor.commands.setContent({ type: 'doc', content: cases } as never, { emitUpdate: false });
    yUndoPluginKey.getState(editor.state)!.undoManager.clear(); // the seed is not the user's edit
    return editor;
  };
  const caseAt = (ed: Editor, n: number) => {
    let pos = -1;
    ed.state.doc.forEach((node, offset, i) => i === n - 1 && (pos = offset));
    return pos;
  };
  const enterInDescription = (ed: Editor, n: number, atEnd = false) => {
    const desc = caseAt(ed, n) + 2; // caseBlock > caseDescription > paragraph
    ed.commands.setTextSelection(atEnd ? desc + ed.state.doc.nodeAt(desc)!.nodeSize - 1 : desc + 1);
    const event = new KeyboardEvent('keydown', { key: 'Enter' });
    return ed.view.someProp('handleKeyDown', (f) => f(ed.view, event));
  };
  const nos = (ed: Editor) => {
    const out: number[] = [];
    ed.state.doc.forEach((c) => out.push(c.attrs.no as number));
    return out;
  };
  const paragraphsOfDescription = (ed: Editor, n: number) => ed.state.doc.child(n - 1).child(0).childCount;

  it('removes an empty 2nd case in one renumbered change, caret at the end of case 1, and undo restores it', () => {
    const editor = make([textCase(1, 'Plan large sur le quai.', 'AYA : Il ne viendra pas.'), emptyCaseJson(2), textCase(3, 'Gros plan.', 'KENJI : Désolé.')]);
    const changes: unknown[] = [];
    editor.on('transaction', ({ transaction }) => transaction.docChanged && changes.push(transaction));

    expect(enterInDescription(editor, 2)).toBe(true);
    expect(nos(editor)).toEqual([1, 2]); // CASE 3 is now CASE 2
    expect(changes).toHaveLength(1); // delete + renumber: one transaction
    const $caret = editor.state.selection.$from;
    expect($caret.node(1).attrs.no).toBe(1);
    expect($caret.parent.textContent).toBe('AYA : Il ne viendra pas.');
    expect($caret.parentOffset).toBe($caret.parent.content.size);

    editor.commands.undo();
    expect(nos(editor)).toEqual([1, 2, 3]);
    expect(editor.state.doc.child(1).textContent).toBe('');
    expect(editor.state.doc.child(2).textContent).toBe('Gros plan.KENJI : Désolé.');
    editor.destroy();
  });

  it('an empty 1st case and a case with text keep Enter’s line split', () => {
    const editor = make([emptyCaseJson(1), textCase(2, 'Gros plan.', 'KENJI : Désolé.')]);
    expect(enterInDescription(editor, 1)).toBe(true);
    expect(nos(editor)).toEqual([1, 2]);
    expect(paragraphsOfDescription(editor, 1)).toBe(2);
    expect(enterInDescription(editor, 2, true)).toBe(true);
    expect(nos(editor)).toEqual([1, 2]);
    expect(paragraphsOfDescription(editor, 2)).toBe(2);
    editor.destroy();
  });

  it('an empty case with a comment or correction attached is kept', () => {
    const editor = make([textCase(1, 'Plan large.', 'AYA : Non.'), emptyCaseJson(2)], [2]);
    expect(enterInDescription(editor, 2)).toBe(true);
    expect(nos(editor)).toEqual([1, 2]);
    expect(paragraphsOfDescription(editor, 2)).toBe(2);
    editor.destroy();
  });

  // Review fix round 1 — comments and corrections point at a case by NUMBER and nothing rewrites it when the
  // cases renumber: removing case 2 would slide case 3's comment onto the wrong case. A later case with
  // something attached refuses the removal too.
  it('is refused when a later case has a comment or correction attached', () => {
    const editor = make([textCase(1, 'Plan large.', 'AYA : Non.'), emptyCaseJson(2), textCase(3, 'Gros plan.', 'KENJI : Désolé.')], [3]);
    expect(enterInDescription(editor, 2)).toBe(true);
    expect(nos(editor)).toEqual([1, 2, 3]);
    expect(paragraphsOfDescription(editor, 2)).toBe(2); // Enter's usual line split
    editor.destroy();
  });

  // Final review M3 — after two concurrent removals the numbers can have gaps ([1, 3, 5]): a case numbered
  // past childCount must still see a later comment. The check is open-ended, not bounded by the case count.
  it('is refused when the case numbers have gaps and a later number carries a comment', () => {
    const editor = make([textCase(1, 'Plan large.', 'AYA : Non.'), emptyCaseJson(3), textCase(5, 'Gros plan.', 'KENJI : Désolé.')], [5]);
    expect(enterInDescription(editor, 2)).toBe(true);
    expect(editor.state.doc.childCount).toBe(3);
    editor.destroy();
  });

  // Final review I1 — the trash button goes through the same guard as Enter: comments and corrections point
  // at a case by NUMBER, so removing a case before one that carries something is refused, with a toast.
  const trash = (ed: Editor, n: number) =>
    ed.view.dom.querySelectorAll('button.ep-case-remove')[n - 1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));

  it('the trash button refuses to remove a case before a commented one and says why', () => {
    const refused: string[] = [];
    const editor = make([textCase(1, 'Plan large.', 'AYA : Non.'), textCase(2, 'Plan moyen.', 'RIN : Oui.'), textCase(3, 'Gros plan.', 'KENJI : Désolé.')], [3], (m) => refused.push(m));
    trash(editor, 2);
    expect(nos(editor)).toEqual([1, 2, 3]);
    expect(editor.state.doc.child(1).textContent).toBe('Plan moyen.RIN : Oui.');
    expect(refused).toEqual(['Impossible de supprimer cette case : elle ou une case suivante a des commentaires ou des corrections.']);
    expect(CASE_REMOVAL_REFUSED).toBe(refused[0]);
    editor.destroy();
  });

  it('the trash button removes a case when only earlier cases carry something', () => {
    const refused: string[] = [];
    const editor = make([textCase(1, 'Plan large.', 'AYA : Non.'), textCase(2, 'Plan moyen.', 'RIN : Oui.'), textCase(3, 'Gros plan.', 'KENJI : Désolé.')], [1], (m) => refused.push(m));
    trash(editor, 2);
    expect(nos(editor)).toEqual([1, 2]);
    expect(editor.state.doc.child(1).textContent).toBe('Gros plan.KENJI : Désolé.');
    expect(refused).toEqual([]);
    editor.destroy();
  });

  it('the trash button does nothing when the editor is read-only', () => {
    const refused: string[] = [];
    const editor = make([textCase(1, 'Plan large.', 'AYA : Non.'), textCase(2, 'Plan moyen.', 'RIN : Oui.'), textCase(3, 'Gros plan.', 'KENJI : Désolé.')], [], (m) => refused.push(m));
    editor.setEditable(false);
    trash(editor, 2);
    expect(nos(editor)).toEqual([1, 2, 3]);
    expect(refused).toEqual([]);
    editor.destroy();
  });
});
