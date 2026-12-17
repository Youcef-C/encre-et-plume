'use client';

// Studio 2B — the editor's formatting row: ↶ ↷ · Style ▾ · B I U · ≡ • · ＋ Ajouter une case (cases
// mode) · Rechercher. Floating layers (Style menu, search box) anchor through useAnchoredPopover.
import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { HEADING_LEVELS } from '../editor/richtext/core';
import { appendCase } from '../editor/richtext/planche-schema';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import { CaretDownIcon, CheckIcon, ListBulletIcon, ListOrderedIcon, RedoIcon, UndoIcon } from '../icons';

/** Studio 6A — the novel manuscript's row: « Style : Corps de texte » · B I Pc · “ ” · — Dialogue ·
 *  Insérer une illustration (no underline, lists or cases). */
export interface NovelToolbar {
  onInsertIllustration: () => void;
}

export default function EditorToolbar({
  editor,
  disabled,
  cases,
  novel,
}: {
  editor: Editor | null;
  disabled?: boolean;
  cases: boolean;
  novel?: NovelToolbar;
}) {
  // Re-render on selection/transaction so pressed states track the caret.
  const [, force] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const rerender = () => force((n) => n + 1);
    editor.on('transaction', rerender);
    editor.on('selectionUpdate', rerender);
    return () => {
      editor.off('transaction', rerender);
      editor.off('selectionUpdate', rerender);
    };
  }, [editor]);

  const ready = !!editor && !disabled;
  const run = (fn: (e: Editor) => void) => () => editor && fn(editor);

  return (
    <div role="toolbar" aria-label="Mise en forme" className="ep-ed-toolbar">
      <span className="ep-ed-group">
        <ToolButton label="Annuler" disabled={!ready} onClick={run((e) => e.chain().focus().undo().run())}>
          <UndoIcon size={14} />
        </ToolButton>
        <ToolButton label="Rétablir" disabled={!ready} onClick={run((e) => e.chain().focus().redo().run())}>
          <RedoIcon size={14} />
        </ToolButton>
      </span>
      <StyleMenu editor={editor} disabled={!ready} novel={!!novel} />
      <span className="ep-ed-group">
        <ToolButton label="Gras" pressed={!!editor?.isActive('bold')} disabled={!ready} onClick={run((e) => e.chain().focus().toggleBold().run())}>
          <span style={{ fontWeight: 900 }}>B</span>
        </ToolButton>
        <ToolButton label="Italique" pressed={!!editor?.isActive('italic')} disabled={!ready} onClick={run((e) => e.chain().focus().toggleItalic().run())}>
          <span style={{ fontStyle: 'italic' }}>I</span>
        </ToolButton>
        {novel ? (
          <ToolButton label="Petites capitales" pressed={!!editor?.isActive('smallCaps')} disabled={!ready} onClick={run((e) => e.chain().focus().toggleMark('smallCaps').run())}>
            <span style={{ fontVariant: 'small-caps' }}>Pc</span>
          </ToolButton>
        ) : (
          <ToolButton label="Souligné" pressed={!!editor?.isActive('underline')} disabled={!ready} onClick={run((e) => e.chain().focus().toggleUnderline().run())}>
            <span style={{ textDecoration: 'underline' }}>U</span>
          </ToolButton>
        )}
      </span>
      {novel ? (
        <>
          <button type="button" className="ep-ed-tool" aria-label="Guillemets" title="Guillemets « »" disabled={!ready} onClick={run(quoteSelection)}>
            “ ”
          </button>
          <button type="button" className="ep-ed-tool" disabled={!ready} onClick={run(startDialogue)}>
            Dialogue
          </button>
          <span aria-hidden="true" className="ep-ed-sep" />
          <button type="button" className="ep-ed-tool" disabled={!ready} onClick={novel.onInsertIllustration}>
            Insérer une illustration
          </button>
        </>
      ) : (
        <span className="ep-ed-group">
          <ToolButton label="Liste numérotée" pressed={!!editor?.isActive('orderedList')} disabled={!ready} onClick={run((e) => e.chain().focus().toggleOrderedList().run())}>
            <ListOrderedIcon size={14} />
          </ToolButton>
          <ToolButton label="Liste à puces" pressed={!!editor?.isActive('bulletList')} disabled={!ready} onClick={run((e) => e.chain().focus().toggleBulletList().run())}>
            <ListBulletIcon size={14} />
          </ToolButton>
        </span>
      )}
      {cases && (
        <>
          <span aria-hidden="true" className="ep-ed-sep" />
          {/* Task 28 — the same action as Shift+Enter in a case (AddCaseShortcut). The hint is visual only:
              aria-keyshortcuts announces it, and the accessible name stays « ＋ Ajouter une case ». */}
          <button
            type="button"
            className="ep-ed-tool"
            disabled={!ready}
            onClick={run((e) => appendCase(e))}
            aria-keyshortcuts="Shift+Enter"
            title="Ajouter une case (Maj+Entrée)"
          >
            ＋ Ajouter une case
            <kbd className="ep-ed-kbd" aria-hidden="true">
              Maj+Entrée
            </kbd>
          </button>
        </>
      )}
      <div style={{ flex: '1 1 auto', minWidth: 12 }} />
      <SearchBox editor={editor} />
    </div>
  );
}

function ToolButton({
  label,
  pressed,
  disabled,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick} className="ep-ed-seg">
      {children}
    </button>
  );
}

/** French typography for the novel row: guillemets with non-breaking spaces around the selection. */
function quoteSelection(e: Editor) {
  const { from, to } = e.state.selection;
  e.chain().focus().insertContentAt(to, '\u00a0»').insertContentAt(from, '«\u00a0').run();
}

/** « — Dialogue »: open the current paragraph with an em dash (French dialogue), once. */
function startDialogue(e: Editor) {
  const { $from } = e.state.selection;
  const start = $from.start();
  if ($from.parent.textContent.startsWith('—')) return void e.chain().focus().run();
  e.chain().focus().insertContentAt(start, '—\u00a0').run();
}

/** « Style ▾ » — Paragraphe / Titre 1–3, a keyboard-operable listbox anchored to the trigger. The novel
 *  row names the current style in the trigger (« Style : Corps de texte ▾ »). */
function StyleMenu({ editor, disabled, novel }: { editor: Editor | null; disabled?: boolean; novel?: boolean }) {
  const [open, setOpen] = useState(false);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(open, (restore) => {
    setOpen(false);
    if (restore) triggerRef.current?.focus();
  }, { width: 170 });
  const level = HEADING_LEVELS.find((l) => editor?.isActive('heading', { level: l }));
  const options: { label: string; selected: boolean; apply: (e: Editor) => void; size?: number }[] = [
    { label: novel ? 'Corps de texte' : 'Paragraphe', selected: !level, apply: (e) => e.chain().focus().setParagraph().run() },
    ...HEADING_LEVELS.map((l) => ({ label: `Titre ${l}`, selected: level === l, apply: (e: Editor) => e.chain().focus().setHeading({ level: l }).run(), size: 22 - l * 3 })),
  ];
  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <button
        ref={triggerRef}
        type="button"
        aria-label="Style ▾"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className="ep-ed-tool"
      >
        {novel ? `Style : ${options.find((o) => o.selected)?.label ?? 'Corps de texte'}` : 'Style'} <CaretDownIcon size={9} />
      </button>
      {open && (
        <div ref={panelRef} style={anchoredPanelStyle(pos, 170)}>
          <ul role="listbox" aria-label="Style de texte" style={{ listStyle: 'none', margin: 0, padding: '4px 0' }}>
            {options.map((o) => (
              <li key={o.label} role="presentation">
                <button
                  type="button"
                  role="option"
                  aria-selected={o.selected}
                  className="ep-menu-item ep-ed-menu-row"
                  onClick={() => {
                    if (editor) o.apply(editor);
                    setOpen(false);
                  }}
                >
                  <span style={{ width: 14, display: 'inline-flex' }}>{o.selected && <CheckIcon size={12} />}</span>
                  <span style={o.size ? { fontFamily: 'var(--font-display)', fontSize: o.size } : undefined}>{o.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Every case-insensitive match of `q`, per text block. ponytail: positions assume a block holds only
 *  text — an inline atom (a hard break) before a match shifts it by one; walk text nodes if that bites. */
export function findMatches(editor: Editor, q: string): { from: number; to: number }[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const out: { from: number; to: number }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const hay = node.textContent.toLowerCase();
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) {
      out.push({ from: pos + 1 + i, to: pos + 1 + i + needle.length });
    }
    return false;
  });
  return out;
}

/** « Rechercher » — a small anchored find box: Enter selects the next match and scrolls to it. */
function SearchBox({ editor }: { editor: Editor | null }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hit, setHit] = useState<{ i: number; n: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(open, (restore) => {
    setOpen(false);
    if (restore) triggerRef.current?.focus();
  }, { width: 260 });

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const next = () => {
    if (!editor) return;
    const matches = findMatches(editor, q);
    if (!matches.length) return setHit({ i: 0, n: 0 });
    const head = editor.state.selection.to;
    const i = Math.max(0, matches.findIndex((m) => m.from >= head));
    const m = matches[i] ?? matches[0]!;
    editor.chain().setTextSelection(m).scrollIntoView().run();
    setHit({ i: matches.indexOf(m) + 1, n: matches.length });
  };

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <button ref={triggerRef} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="ep-ed-tool" disabled={!editor}>
        Rechercher
      </button>
      {open && (
        <div ref={panelRef} role="dialog" aria-label="Rechercher dans le scénario" style={{ ...anchoredPanelStyle(pos, 260), padding: 10 }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              next();
            }}
            style={{ display: 'flex', gap: 6, alignItems: 'center' }}
          >
            <input
              ref={inputRef}
              className="ep-input"
              aria-label="Texte à rechercher"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setHit(null);
              }}
              placeholder="Rechercher…"
              style={{ flex: 1, minWidth: 0, padding: '7px 9px', fontSize: 12 }}
            />
            <button type="submit" className="ep-btn-dark" style={{ padding: '7px 10px', fontSize: 12, minHeight: 34 }}>
              Suivant
            </button>
          </form>
          {hit && (
            <div role="status" style={{ marginTop: 7, fontSize: 11, color: 'var(--muted)' }}>
              {hit.n === 0 ? 'Aucun résultat' : `${hit.i} / ${hit.n}`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
