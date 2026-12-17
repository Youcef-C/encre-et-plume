// AD-8 — the shared rich text editor (articles, contest description and rules). Real TipTap under jsdom;
// only the upload pipeline is stubbed (UploadControl hands back a finished media, as after a real upload).
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/core';
import RichTextEditor from '../components/richtext/RichTextEditor';

vi.mock('../components/UploadControl', () => ({
  default: (p: { kind: string; label: string; onUploaded: (m: unknown, name?: string, size?: number) => void }) => (
    <button
      type="button"
      onClick={() =>
        p.kind === 'article_document'
          ? p.onUploaded({ id: 'd1', kind: 'article_document', variants: { orig: 'https://cdn.test/reglement.pdf' } }, 'reglement.pdf', 12345)
          : p.onUploaded({ id: 'i1', kind: p.kind, variants: { orig: 'https://cdn.test/o.jpg', web: 'https://cdn.test/web.jpg', thumb: 'https://cdn.test/t.jpg' } }, 'planche.jpg', 999)
      }
    >
      {`Téléverser (${p.label})`}
    </button>
  ),
}));

function setup(value = '', maxTextLength = 50_000) {
  const onChange = vi.fn();
  render(
    <RichTextEditor label="Corps" value={value} onChange={onChange} maxTextLength={maxTextLength} imageKind="article" documentKind="article_document" />,
  );
  return { onChange, user: userEvent.setup() };
}

/** The live TipTap instance (TipTap hangs it on its contenteditable). */
async function editorOf(): Promise<Editor> {
  const box = await screen.findByRole('textbox', { name: 'Corps' });
  return (box as HTMLElement & { editor: Editor }).editor;
}

const lastHtml = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0] as string;

const BUTTONS = [
  'Annuler', 'Rétablir',
  'Gras', 'Italique', 'Souligné', 'Barré',
  'Aligner à gauche', 'Centrer', 'Aligner à droite', 'Justifier',
  'Liste à puces', 'Liste numérotée',
  'Citation', 'Séparateur',
  'Lien', 'Image', 'Fichier', 'Vidéo',
  'Effacer la mise en forme',
];

describe('RichTextEditor', () => {
  it('shows every toolbar control with its French label and tooltip', async () => {
    setup();
    await editorOf();
    const toolbar = screen.getByRole('toolbar', { name: 'Mise en forme' });
    for (const name of BUTTONS) {
      const btn = screen.getByRole('button', { name });
      expect(toolbar).toContainElement(btn);
      expect(btn).toHaveAttribute('title', name);
    }
    expect(screen.getByRole('combobox', { name: 'Style' })).toHaveTextContent('Paragraphe');
  });

  it('« Gras » on a selection emits <strong> and the button reads pressed', async () => {
    const { onChange, user } = setup('<p>Bonjour</p>');
    const editor = await editorOf();
    act(() => void editor.commands.selectAll());
    await user.click(screen.getByRole('button', { name: 'Gras' }));
    expect(lastHtml(onChange)).toBe('<p><strong>Bonjour</strong></p>');
    expect(screen.getByRole('button', { name: 'Gras' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('« Centrer » writes the alignment as a class, never a style', async () => {
    const { onChange, user } = setup('<p>Bonjour</p>');
    await editorOf();
    await user.click(screen.getByRole('button', { name: 'Centrer' }));
    expect(lastHtml(onChange)).toBe('<p class="ep-align-center">Bonjour</p>');
    expect(screen.getByRole('button', { name: 'Centrer' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('« Style » turns the paragraph into a Titre 2', async () => {
    const { onChange, user } = setup('<p>Bonjour</p>');
    await editorOf();
    await user.click(screen.getByRole('combobox', { name: 'Style' }));
    await user.click(screen.getByRole('option', { name: 'Titre 2' }));
    expect(lastHtml(onChange)).toBe('<h2>Bonjour</h2>');
  });

  it('inserts a Vimeo link as an empty provider + id block', async () => {
    const { onChange, user } = setup();
    await editorOf();
    await user.click(screen.getByRole('button', { name: 'Vidéo' }));
    await user.type(screen.getByLabelText('Lien de la vidéo'), 'https://vimeo.com/123456789');
    await user.click(screen.getByRole('button', { name: 'Insérer' }));
    expect(lastHtml(onChange)).toContain('<div data-video-provider="vimeo" data-video-id="123456789"></div>');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('refuses a link that is not a supported video and inserts nothing', async () => {
    const { onChange, user } = setup();
    await editorOf();
    await user.click(screen.getByRole('button', { name: 'Vidéo' }));
    await user.type(screen.getByLabelText('Lien de la vidéo'), 'https://example.com');
    await user.click(screen.getByRole('button', { name: 'Insérer' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Ce lien n’est pas une vidéo YouTube, Vimeo ou Dailymotion.');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('an uploaded PDF becomes an attachment link with its name and size', async () => {
    const { onChange, user } = setup();
    await editorOf();
    await user.click(screen.getByRole('button', { name: 'Fichier' }));
    await user.click(screen.getByRole('button', { name: /Téléverser/ }));
    expect(lastHtml(onChange)).toContain(
      '<a data-attachment="" data-name="reglement.pdf" data-size="12345" href="https://cdn.test/reglement.pdf">reglement.pdf</a>',
    );
  });

  it('the image dialog refuses to insert without alt text, then inserts a figure with its caption', async () => {
    const { onChange, user } = setup();
    await editorOf();
    await user.click(screen.getByRole('button', { name: 'Image' }));
    await user.click(screen.getByRole('button', { name: /Téléverser/ }));
    await user.click(screen.getByRole('button', { name: 'Insérer' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Le texte alternatif est obligatoire.');
    expect(onChange).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText('Texte alternatif'), 'Une planche');
    await user.type(screen.getByLabelText('Légende'), 'Planche 3');
    await user.click(screen.getByRole('button', { name: 'Insérer' }));
    expect(lastHtml(onChange)).toContain('<figure><img src="https://cdn.test/web.jpg" alt="Une planche"><figcaption>Planche 3</figcaption></figure>');
  });

  it('a link goes through a small dialog and carries the rel the server keeps', async () => {
    const { onChange, user } = setup('<p>Bonjour</p>');
    const editor = await editorOf();
    act(() => void editor.commands.selectAll());
    await user.click(screen.getByRole('button', { name: 'Lien' }));
    await user.type(screen.getByLabelText('Adresse du lien'), 'encre-et-plume.fr');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(lastHtml(onChange)).toBe('<p><a rel="noopener noreferrer" href="https://encre-et-plume.fr">Bonjour</a></p>');
  });

  // Final review C-I1: the server keeps root-relative links (`/concours`), so the editor must too.
  it('a stored root-relative link survives loading, and typing `/concours` stores `/concours`', async () => {
    const { onChange, user } = setup('<p><a rel="noopener noreferrer" href="/concours">règlement</a> et <a href="//evil.test">x</a></p>');
    const editor = await editorOf();
    expect(editor.getHTML()).toBe('<p><a rel="noopener noreferrer" href="/concours">règlement</a> et x</p>'); // `//host` stays refused
    act(() => void editor.commands.setContent('<p>Classement</p>'));
    act(() => void editor.commands.selectAll());
    await user.click(screen.getByRole('button', { name: 'Lien' }));
    await user.type(screen.getByLabelText('Adresse du lien'), '/concours');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(lastHtml(onChange)).toBe('<p><a rel="noopener noreferrer" href="/concours">Classement</a></p>');
  });

  it('pasted styling is reduced to what the schema allows', async () => {
    const { onChange } = setup();
    const box = await screen.findByRole('textbox', { name: 'Corps' });
    const html = '<span style="font-size:40px">x</span>';
    fireEvent.paste(box, { clipboardData: { types: ['text/html', 'text/plain'], getData: (t: string) => ({ 'text/html': html, 'text/plain': 'x' })[t] ?? '' } });
    await waitFor(() => expect(lastHtml(onChange)).toBe('<p>x</p>'));
  });

  it('a value set from outside replaces the content without echoing it back', async () => {
    const onChange = vi.fn();
    const props = { label: 'Corps', onChange, maxTextLength: 50_000, imageKind: 'article', documentKind: 'article_document' } as const;
    const { rerender } = render(<RichTextEditor {...props} value="<p>Avant</p>" />);
    const editor = await editorOf();
    rerender(<RichTextEditor {...props} value='<h3 class="ep-align-right">Après</h3>' />);
    expect(editor.getHTML()).toBe('<h3 class="ep-align-right">Après</h3><p></p>');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('loads the sanitized HTML the server returns back into the same blocks', async () => {
    const stored =
      '<figure><img src="https://cdn.test/web.jpg" alt="Une planche" /><figcaption>Planche 3</figcaption></figure>' +
      '<a data-attachment data-name="reglement.pdf" data-size="12345" href="https://cdn.test/reglement.pdf" rel="noopener noreferrer">reglement.pdf</a>' +
      '<div data-video-provider="youtube" data-video-id="dQw4w9WgXcQ"></div>' +
      '<p class="ep-align-justify"><a rel="noopener noreferrer" href="https://encre-et-plume.fr">lien</a></p>';
    setup(stored);
    expect((await editorOf()).getHTML()).toBe(
      '<figure><img src="https://cdn.test/web.jpg" alt="Une planche"><figcaption>Planche 3</figcaption></figure>' +
        '<a data-attachment="" data-name="reglement.pdf" data-size="12345" href="https://cdn.test/reglement.pdf">reglement.pdf</a>' +
        '<div data-video-provider="youtube" data-video-id="dQw4w9WgXcQ"></div>' +
        '<p class="ep-align-justify"><a rel="noopener noreferrer" href="https://encre-et-plume.fr">lien</a></p>',
    );
  });

  it('counts the visible text like the server and turns red past the limit', async () => {
    setup('<p>Bonjour</p><p>le <strong>monde</strong></p>', 50_000);
    await editorOf();
    expect(screen.getByText(/caractères$/).textContent).toMatch(/^15\s\/\s50\s000 caractères$/);
  });

  it('the counter uses the danger colour past the limit', async () => {
    setup('<p>Bonjour</p>', 5);
    await editorOf();
    expect(screen.getByText(/caractères$/)).toHaveStyle({ color: 'var(--danger)' });
  });
});
