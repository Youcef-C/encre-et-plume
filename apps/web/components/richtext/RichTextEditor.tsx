'use client';

// AD-8 — the shared rich text editor of articles and contest texts (description, rules). It emits the
// HTML the server sanitizer keeps (see rich-blocks.ts), counts visible text the way the server does,
// and hands images and files to the media pipeline through its toolbar dialogs.
import { useEffect, useId } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { AlignClass, Attachment, Figure, Video, isAllowedHref } from '../editor/richtext/rich-blocks';
import RichTextToolbar from './RichTextToolbar';
import '../news/news.css';
import './richtext.css';

export interface RichTextEditorProps {
  label: string;
  value: string;
  onChange: (html: string) => void;
  maxTextLength: number;
  imageKind: 'article' | 'contest';
  documentKind: 'article_document';
  id?: string;
}

const EXTENSIONS = [
  StarterKit.configure({
    heading: { levels: [2, 3] },
    link: {
      openOnClick: false,
      // Exactly what the server writes back (it forces this rel and drops target/class).
      HTMLAttributes: { rel: 'noopener noreferrer', target: null, class: null },
      isAllowedUri: isAllowedHref,
    },
  }),
  AlignClass,
  Figure,
  Attachment,
  Video,
];

/** '' for an empty document (a required-field check upstream sees nothing typed), without the empty
 *  paragraph StarterKit keeps after a last heading or block so the caret can get past it. */
const htmlOf = (editor: Editor) => (editor.isEmpty ? '' : editor.getHTML().replace(/<p><\/p>$/, ''));

/** Visible characters as `richTextLength` counts them on the server: blocks glued, spaces collapsed. */
const textLength = (editor: Editor) =>
  editor.getText({ blockSeparator: '', textSerializers: { hardBreak: () => '' } }).replace(/\s+/g, ' ').trim().length;

const fmt = new Intl.NumberFormat('fr-FR');

export default function RichTextEditor({ label, value, onChange, maxTextLength, imageKind, documentKind, id }: RichTextEditorProps) {
  const uid = useId();
  const labelId = `${uid}-label`;
  const counterId = `${uid}-count`;

  const editor = useEditor({
    extensions: EXTENSIONS,
    content: value,
    immediatelyRender: false, // SSR: the editor mounts on the client only
    shouldRerenderOnTransaction: true, // toolbar pressed states and the counter follow the caret
    editorProps: {
      attributes: {
        ...(id ? { id } : {}),
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-labelledby': labelId,
        'aria-describedby': counterId,
        class: 'ep-rte-content ep-news-body',
      },
      // An attachment is an uneditable link inside the page: a click selects it, never follows it.
      handleDOMEvents: {
        click: (_view, e) => {
          if ((e.target as Element | null)?.closest?.('a')) e.preventDefault();
          return false;
        },
      },
    },
    onUpdate: ({ editor: ed }) => onChange(htmlOf(ed)),
  });

  // A value set from outside (form reset, a loaded article) replaces the content, outside the undo history;
  // our own echo does not.
  useEffect(() => {
    if (editor && value !== htmlOf(editor)) editor.chain().setMeta('addToHistory', false).setContent(value, { emitUpdate: false }).run();
  }, [editor, value]);

  const count = editor ? textLength(editor) : 0;
  const over = count > maxTextLength;

  return (
    <div className="ep-rte">
      <div id={labelId} className="ep-label" onClick={() => editor?.commands.focus()} style={{ marginBottom: 6 }}>
        {label}
      </div>
      <div className="ep-rte-card">
        <RichTextToolbar editor={editor} imageKind={imageKind} documentKind={documentKind} />
        <EditorContent editor={editor} />
      </div>
      <p id={counterId} className="ep-rte-count" style={{ color: over ? 'var(--danger)' : 'var(--muted2)' }}>
        {`${fmt.format(count)} / ${fmt.format(maxTextLength)} caractères`}
      </p>
    </div>
  );
}
