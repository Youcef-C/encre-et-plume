'use client';

// AD-8 — the rich text toolbar (word-processor row) and its dialogs: link, image, file, video. Dialogs
// reuse the appels modal shell, portalled to <body> so a surrounding modal or form never receives their
// keys, clicks or submit.
import { Fragment, useId, useState, type ComponentType, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import { parseVideoUrl, type MediaResponse, type MediaVariants } from '@encre-et-plume/shared';
import OnBrandSelect from '../form/OnBrandSelect';
import UploadControl from '../UploadControl';
import { DialogShell, errText, footerBtn, sectionLabel } from '../appels/modalShell';
import { isAllowedHref, type RichAlign } from '../editor/richtext/rich-blocks';
import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  BoldIcon,
  ClearFormatIcon,
  ImageIcon,
  ItalicIcon,
  LinkIcon,
  ListBulletIcon,
  ListOrderedIcon,
  MinusIcon,
  PaperclipIcon,
  QuoteIcon,
  RedoIcon,
  StrikeIcon,
  UnderlineIcon,
  UndoIcon,
  VideoIcon,
} from '../icons';

type Icon = ComponentType<{ size?: number }>;
type DialogKind = 'link' | 'image' | 'file' | 'video';

const ALIGNS: [string, RichAlign | null, Icon][] = [
  ['Aligner à gauche', null, AlignLeftIcon],
  ['Centrer', 'ep-align-center', AlignCenterIcon],
  ['Aligner à droite', 'ep-align-right', AlignRightIcon],
  ['Justifier', 'ep-align-justify', AlignJustifyIcon],
];

export default function RichTextToolbar({
  editor,
  imageKind,
  documentKind,
}: {
  editor: Editor | null;
  imageKind: 'article' | 'contest';
  documentKind: 'article_document';
}) {
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const off = !editor;
  const run = (fn: (e: Editor) => void) => () => editor && fn(editor);
  const active = (name: string, attrs?: Record<string, unknown>) => !!editor?.isActive(name, attrs);
  // The caret's block: its alignment drives the four pressed states (no class = left).
  const align = (editor?.state.selection.$from.parent.attrs.align as RichAlign | null | undefined) ?? null;
  const style = active('heading', { level: 2 }) ? 'h2' : active('heading', { level: 3 }) ? 'h3' : 'p';

  const tool = (label: string, Glyph: Icon, onClick: () => void, pressed?: boolean, disabled = off) => (
    <button type="button" className="ep-rte-btn" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      <Glyph size={16} />
    </button>
  );
  const close = () => {
    setDialog(null);
    editor?.commands.focus();
  };

  return (
    <div role="toolbar" aria-label="Mise en forme" className="ep-rte-toolbar">
      <span className="ep-rte-group">
        {tool('Annuler', UndoIcon, run((e) => e.chain().focus().undo().run()), undefined, off || !editor.can().undo())}
        {tool('Rétablir', RedoIcon, run((e) => e.chain().focus().redo().run()), undefined, off || !editor.can().redo())}
      </span>
      <span className="ep-rte-group ep-rte-style">
        <OnBrandSelect
          aria-label="Style"
          value={style}
          disabled={off}
          onChange={(ev) =>
            editor &&
            (ev.target.value === 'p'
              ? editor.chain().focus().setParagraph().run()
              : editor.chain().focus().setHeading({ level: ev.target.value === 'h2' ? 2 : 3 }).run())
          }
        >
          <option value="p">Paragraphe</option>
          <option value="h2">Titre 2</option>
          <option value="h3">Titre 3</option>
        </OnBrandSelect>
      </span>
      <span className="ep-rte-group">
        {tool('Gras', BoldIcon, run((e) => e.chain().focus().toggleBold().run()), active('bold'))}
        {tool('Italique', ItalicIcon, run((e) => e.chain().focus().toggleItalic().run()), active('italic'))}
        {tool('Souligné', UnderlineIcon, run((e) => e.chain().focus().toggleUnderline().run()), active('underline'))}
        {tool('Barré', StrikeIcon, run((e) => e.chain().focus().toggleStrike().run()), active('strike'))}
      </span>
      <span className="ep-rte-group">
        {ALIGNS.map(([label, cls, Glyph]) => (
          <Fragment key={label}>{tool(label, Glyph, run((e) => e.chain().focus().setAlign(cls).run()), !off && align === cls)}</Fragment>
        ))}
      </span>
      <span className="ep-rte-group">
        {tool('Liste à puces', ListBulletIcon, run((e) => e.chain().focus().toggleBulletList().run()), active('bulletList'))}
        {tool('Liste numérotée', ListOrderedIcon, run((e) => e.chain().focus().toggleOrderedList().run()), active('orderedList'))}
      </span>
      <span className="ep-rte-group">
        {tool('Citation', QuoteIcon, run((e) => e.chain().focus().toggleBlockquote().run()), active('blockquote'))}
        {tool('Séparateur', MinusIcon, run((e) => e.chain().focus().setHorizontalRule().run()))}
      </span>
      <span className="ep-rte-group">
        {tool('Lien', LinkIcon, () => setDialog('link'))}
        {tool('Image', ImageIcon, () => setDialog('image'))}
        {tool('Fichier', PaperclipIcon, () => setDialog('file'))}
        {tool('Vidéo', VideoIcon, () => setDialog('video'))}
      </span>
      <span className="ep-rte-group">
        {tool('Effacer la mise en forme', ClearFormatIcon, run((e) => e.chain().focus().unsetAllMarks().clearNodes().setAlign(null).run()))}
      </span>

      {editor && dialog === 'link' && <LinkDialog editor={editor} onClose={close} />}
      {editor && dialog === 'image' && <ImageDialog editor={editor} kind={imageKind} onClose={close} />}
      {editor && dialog === 'file' && <FileDialog editor={editor} kind={documentKind} onClose={close} />}
      {editor && dialog === 'video' && <VideoDialog editor={editor} onClose={close} />}
    </div>
  );
}

/** The shell, outside the surrounding DOM (portal) and with its keys kept to itself (React events bubble through portals). */
function Dialog({ title, onClose, onConfirm, confirmLabel, busy, children }: {
  title: string;
  onClose: () => void;
  onConfirm?: () => void;
  confirmLabel?: string;
  busy?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return createPortal(
    <div onKeyDown={(e) => e.stopPropagation()}>
      <DialogShell
        id={id}
        title={title}
        onClose={onClose}
        footer={
          <>
            <button type="button" onClick={onClose} className="ep-btn-secondary" style={{ ...footerBtn, minHeight: 44 }}>
              Annuler
            </button>
            {onConfirm && (
              <button type="button" onClick={onConfirm} disabled={busy} className="ep-btn-primary" style={{ ...footerBtn, minHeight: 44 }}>
                {confirmLabel}
              </button>
            )}
          </>
        }
      >
        {children}
      </DialogShell>
    </div>,
    document.body,
  );
}

function Field({ id, label, value, onChange, onEnter, placeholder, invalid, required }: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  onEnter?: () => void;
  placeholder?: string;
  invalid?: boolean;
  required?: boolean;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <label htmlFor={id} style={sectionLabel}>
        {label}
      </label>
      <input
        id={id}
        className="ep-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && onEnter) {
            e.preventDefault();
            onEnter();
          }
        }}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        aria-required={required || undefined}
        style={{ fontSize: 13, minHeight: 44 }}
      />
    </div>
  );
}

const Alert = ({ children }: { children: ReactNode }) => (
  <p role="alert" style={{ ...errText, margin: 0 }}>
    {children}
  </p>
);

function LinkDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const current = (editor.getAttributes('link').href as string | undefined) ?? '';
  const [url, setUrl] = useState(current);
  const [error, setError] = useState('');
  const confirm = () => {
    const v = url.trim();
    if (!v) return remove();
    // A scheme or a site path (`/concours`) stays as typed; an address becomes mailto:, anything else https://.
    const href = /^[a-z][a-z0-9+.-]*:/i.test(v) || /^\/(?!\/)/.test(v) ? v : /^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/.test(v) ? `mailto:${v}` : `https://${v}`;
    if (!isAllowedHref(href)) return setError('Ce lien n’est pas valide.');
    const chain = editor.chain().focus();
    if (editor.state.selection.empty && !editor.isActive('link')) {
      chain.insertContent({ type: 'text', text: v, marks: [{ type: 'link', attrs: { href } }] }).run();
    } else {
      chain.extendMarkRange('link').setLink({ href }).run();
    }
    onClose();
  };
  const remove = () => {
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    onClose();
  };
  return (
    <Dialog title="Lien" onClose={onClose} onConfirm={confirm} confirmLabel="Valider">
      <Field id="ep-rte-link" label="Adresse du lien" value={url} onChange={setUrl} onEnter={confirm} placeholder="https://" invalid={!!error} />
      {error && <Alert>{error}</Alert>}
      {current && (
        <button type="button" onClick={remove} className="ep-btn-secondary" style={{ minHeight: 44, fontSize: 12, alignSelf: 'flex-start', padding: '9px 14px' }}>
          Retirer le lien
        </button>
      )}
    </Dialog>
  );
}

function ImageDialog({ editor, kind, onClose }: { editor: Editor; kind: 'article' | 'contest'; onClose: () => void }) {
  const [src, setSrc] = useState('');
  const [alt, setAlt] = useState('');
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const confirm = () => {
    if (!src) return setError('Aucune image téléversée.');
    if (!alt.trim()) return setError('Le texte alternatif est obligatoire.');
    editor.chain().focus().insertFigure({ src, alt: alt.trim(), caption: caption.trim() }).run();
    onClose();
  };
  return (
    <Dialog title="Image" onClose={onClose} onConfirm={confirm} confirmLabel="Insérer" busy={busy}>
      <UploadControl kind={kind} label="Image" onBusyChange={setBusy} onUploaded={(m: MediaResponse) => setSrc((m.variants as MediaVariants).web)} />
      <Field id="ep-rte-alt" label="Texte alternatif" value={alt} onChange={setAlt} placeholder="Ce que montre l’image" invalid={!!error && !!src} required />
      <Field id="ep-rte-caption" label="Légende" value={caption} onChange={setCaption} placeholder="Facultative" />
      {error && <Alert>{error}</Alert>}
    </Dialog>
  );
}

function FileDialog({ editor, kind, onClose }: { editor: Editor; kind: 'article_document'; onClose: () => void }) {
  return (
    <Dialog title="Fichier" onClose={onClose}>
      <UploadControl
        kind={kind}
        label="Fichier PDF ou texte"
        onUploaded={(m: MediaResponse, name?: string, size?: number) => {
          editor.chain().focus().insertAttachment({ href: (m.variants as MediaVariants).orig, name: name ?? 'Document', size: size ?? 0 }).run();
          onClose();
        }}
      />
    </Dialog>
  );
}

function VideoDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const confirm = () => {
    const video = parseVideoUrl(url);
    if (!video) return setError('Ce lien n’est pas une vidéo YouTube, Vimeo ou Dailymotion.');
    editor.chain().focus().insertVideo(video).run();
    onClose();
  };
  return (
    <Dialog title="Vidéo" onClose={onClose} onConfirm={confirm} confirmLabel="Insérer">
      <Field id="ep-rte-video" label="Lien de la vidéo" value={url} onChange={setUrl} onEnter={confirm} placeholder="https://www.youtube.com/watch?v=…" invalid={!!error} />
      {error && <Alert>{error}</Alert>}
    </Dialog>
  );
}
