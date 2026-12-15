// PUB-2 — thread behaviour: post, reply, hearts, hidden placeholder, comments off, report entry.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, CommentDto } from '@encre-et-plume/shared';

const push = vi.fn();
const sess = vi.hoisted(() => ({ loading: false }));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: null, loading: sess.loading }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, getComments: vi.fn(), postComment: vi.fn(), heartComment: vi.fn(), createReport: vi.fn(), moderateComment: vi.fn() };
});

import * as api from '../lib/api';
import CommentThread from '../components/comments/CommentThread';

const me = { id: 'me', displayName: 'Camille' } as AccountSummary;
const c = (o: Partial<CommentDto> = {}): CommentDto => ({
  id: 'c1', authorId: 'u2', authorName: 'Aya', authorSlug: 'aya', authorAvatar: null, body: 'Superbe planche',
  hidden: false, heartCount: 2, viewerHearted: false, createdAt: new Date().toISOString(), replies: [], ...o,
});
const page = (items: CommentDto[], o = {}) => ({ items, total: items.length, nextCursor: null, allowComments: true, canModerate: false, ...o });
const renderThread = (account: AccountSummary | null = me) =>
  render(<CommentThread targetType="illustration" targetId="i1" account={account} heading={(n) => <h2>Commentaires {n}</h2>} />);

describe('CommentThread (PUB-2)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows skeleton, then the comments with author, text and hearts', async () => {
    vi.mocked(api.getComments).mockResolvedValue(page([c()]));
    renderThread();
    expect(screen.getByText('Chargement des commentaires')).toBeInTheDocument();
    expect(await screen.findByText('Superbe planche')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Aya' })).toHaveAttribute('href', '/aya');
    expect(screen.getByRole('heading', { name: 'Commentaires 1' })).toBeInTheDocument();
  });

  it('blocks empty and whitespace-only comments', async () => {
    vi.mocked(api.getComments).mockResolvedValue(page([]));
    renderThread();
    const box = await screen.findByLabelText('Ajouter un commentaire');
    await userEvent.type(box, '   ');
    expect(screen.getByRole('button', { name: 'Publier' })).toBeDisabled();
  });

  it('publishes a comment on top of the list and clears the composer', async () => {
    vi.mocked(api.getComments).mockResolvedValue(page([]));
    vi.mocked(api.postComment).mockResolvedValue(c({ id: 'new', body: 'Bravo', authorName: 'Camille' }));
    renderThread();
    await userEvent.type(await screen.findByLabelText('Ajouter un commentaire'), 'Bravo');
    await userEvent.click(screen.getByRole('button', { name: 'Publier' }));
    expect(api.postComment).toHaveBeenCalledWith({ targetType: 'illustration', targetId: 'i1', body: 'Bravo' });
    expect(await screen.findByText('Bravo')).toBeInTheDocument();
    expect(screen.getByLabelText('Ajouter un commentaire')).toHaveValue('');
  });

  it('keeps the typed text and shows an alert when posting fails', async () => {
    vi.mocked(api.getComments).mockResolvedValue(page([]));
    vi.mocked(api.postComment).mockRejectedValue({ statusCode: 429, message: 'Trop de commentaires envoyés.' });
    renderThread();
    await userEvent.type(await screen.findByLabelText('Ajouter un commentaire'), 'Bravo');
    await userEvent.click(screen.getByRole('button', { name: 'Publier' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Trop de commentaires envoyés.');
    expect(screen.getByLabelText('Ajouter un commentaire')).toHaveValue('Bravo');
  });

  it('replies nest under the parent', async () => {
    vi.mocked(api.getComments).mockResolvedValue(page([c()]));
    vi.mocked(api.postComment).mockResolvedValue(c({ id: 'r1', body: 'Merci !' }));
    renderThread();
    await userEvent.click(await screen.findByRole('button', { name: 'Répondre' }));
    await userEvent.type(screen.getByLabelText('Répondre à Aya'), 'Merci !');
    await userEvent.click(within(screen.getByLabelText('Répondre à Aya').closest('form')!).getByRole('button', { name: 'Publier' }));
    expect(api.postComment).toHaveBeenCalledWith({ targetType: 'illustration', targetId: 'i1', body: 'Merci !', parentId: 'c1' });
    expect(await screen.findByText('Merci !')).toBeInTheDocument();
  });

  it('hearts optimistically and rolls back on failure', async () => {
    vi.mocked(api.getComments).mockResolvedValue(page([c()]));
    vi.mocked(api.heartComment).mockResolvedValueOnce({ heartCount: 3, viewerHearted: true });
    renderThread();
    const heart = await screen.findByRole('button', { name: /Aimer le commentaire de Aya/ });
    await userEvent.click(heart);
    await waitFor(() => expect(screen.getByRole('button', { name: /Retirer le j'aime/ })).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByRole('button', { name: /Retirer le j'aime/ })).toHaveTextContent('3');

    vi.mocked(api.heartComment).mockRejectedValueOnce(new Error('x'));
    await userEvent.click(screen.getByRole('button', { name: /Retirer le j'aime/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/j'aime/);
    expect(screen.getByRole('button', { name: /Retirer le j'aime/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('hearting before the session resolves does not redirect', async () => {
    vi.mocked(api.getComments).mockResolvedValue(page([c()]));
    sess.loading = true;
    renderThread(null);
    await userEvent.click(await screen.findByRole('button', { name: /Aimer le commentaire/ }));
    sess.loading = false;
    expect(push).not.toHaveBeenCalled();
    expect(api.heartComment).not.toHaveBeenCalled();
  });

  it('a visitor hearting goes to sign-in', async () => {
    vi.mocked(api.getComments).mockResolvedValue(page([c()]));
    renderThread(null);
    await userEvent.click(await screen.findByRole('button', { name: /Aimer le commentaire/ }));
    expect(push).toHaveBeenCalledWith('/connexion?redirect=%2F');
    expect(api.heartComment).not.toHaveBeenCalled();
  });

  it('renders a placeholder for a hidden comment, with no hearts or reply', async () => {
    vi.mocked(api.getComments).mockResolvedValue(page([c({ hidden: true, body: '', canRestore: true })]));
    renderThread();
    expect(await screen.findByText('Commentaire masqué')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Répondre' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Aimer/ })).not.toBeInTheDocument();
  });

  it('F-14: an erased author\'s comment is a « Commentaire supprimé » placeholder that keeps its replies', async () => {
    const gone = c({ id: 'gone', deleted: true, authorId: '', authorName: 'Utilisateur supprimé', authorSlug: '', body: '', heartCount: 0, replies: [c({ id: 'r1', body: 'Merci !' })] });
    vi.mocked(api.getComments).mockResolvedValue(page([gone]));
    renderThread();
    expect(await screen.findByText('Commentaire supprimé')).toBeInTheDocument();
    expect(screen.getByText('Merci !')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Utilisateur supprimé' })).not.toBeInTheDocument();
    // Nothing to act on: one reply's hearts and menu, none on the placeholder.
    expect(screen.getAllByRole('button', { name: /Aimer/ })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /Actions sur le commentaire/ })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Répondre' })).not.toBeInTheDocument();
  });

  it('drops the composer and replies when the chapter turned comments off', async () => {
    vi.mocked(api.getComments).mockResolvedValue(page([c()], { allowComments: false }));
    renderThread();
    expect(await screen.findByText('Superbe planche')).toBeInTheDocument();
    expect(screen.getByText(/commentaires sont désactivés/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Ajouter un commentaire')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Répondre' })).not.toBeInTheDocument();
  });

  it('« Signaler » opens the report flow for that comment, not on your own comment', async () => {
    vi.mocked(api.getComments).mockResolvedValue(page([c(), c({ id: 'mine', authorId: 'me', authorName: 'Camille' })]));
    renderThread();
    await screen.findByText('Aya');
    expect(screen.getAllByRole('button', { name: /Actions sur le commentaire/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Actions sur le commentaire de Aya' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Signaler' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('pages with « Voir plus de commentaires »', async () => {
    vi.mocked(api.getComments).mockResolvedValueOnce(page([c()], { nextCursor: 'c1' })).mockResolvedValueOnce(page([c({ id: 'c0', body: 'Plus ancien' })]));
    renderThread();
    await userEvent.click(await screen.findByRole('button', { name: 'Voir plus de commentaires' }));
    expect(api.getComments).toHaveBeenLastCalledWith('illustration', 'i1', 'c1');
    expect(await screen.findByText('Plus ancien')).toBeInTheDocument();
    expect(screen.getByText('Superbe planche')).toBeInTheDocument();
  });

  it('shows a retry when loading fails', async () => {
    vi.mocked(api.getComments).mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(page([c()]));
    renderThread();
    await userEvent.click(await screen.findByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByText('Superbe planche')).toBeInTheDocument();
  });

  describe('moderation (AD-5)', () => {
    const modPage = (items: CommentDto[]) => page(items, { canModerate: true });

    it('shows no moderation control to an ordinary reader', async () => {
      vi.mocked(api.getComments).mockResolvedValue(page([c()]));
      renderThread();
      await screen.findByText('Aya');
      await userEvent.click(screen.getByRole('button', { name: 'Actions sur le commentaire de Aya' }));
      expect(screen.queryByRole('menuitem', { name: 'Masquer' })).not.toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Supprimer' })).not.toBeInTheDocument();
    });

    it('Masquer swaps the comment for the placeholder and offers Rétablir', async () => {
      vi.mocked(api.getComments).mockResolvedValue(modPage([c()]));
      vi.mocked(api.moderateComment).mockResolvedValue({ id: 'c1', status: 'hidden' });
      renderThread();
      await screen.findByText('Superbe planche');
      await userEvent.click(screen.getByRole('button', { name: 'Actions sur le commentaire de Aya' }));
      await userEvent.click(screen.getByRole('menuitem', { name: 'Masquer' }));
      expect(api.moderateComment).toHaveBeenCalledWith('c1', 'hide');
      expect(await screen.findByText('Commentaire masqué')).toBeInTheDocument();
      expect(screen.queryByText('Superbe planche')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Rétablir le commentaire de Aya' })).toBeInTheDocument();
    });

    it('Rétablir reloads the thread so the text comes back from the server', async () => {
      vi.mocked(api.getComments).mockResolvedValueOnce(modPage([c({ hidden: true, body: '', canRestore: true })])).mockResolvedValueOnce(modPage([c()]));
      vi.mocked(api.moderateComment).mockResolvedValue({ id: 'c1', status: 'visible' });
      renderThread();
      await userEvent.click(await screen.findByRole('button', { name: 'Rétablir le commentaire de Aya' }));
      expect(api.moderateComment).toHaveBeenCalledWith('c1', 'unhide');
      expect(await screen.findByText('Superbe planche')).toBeInTheDocument();
    });

    it('no « Rétablir » on an item the server marks as not restorable by this viewer', async () => {
      vi.mocked(api.getComments).mockResolvedValue(modPage([c({ hidden: true, body: '', canRestore: false })]));
      renderThread();
      expect(await screen.findByText('Commentaire masqué')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Rétablir/ })).not.toBeInTheDocument();
    });

    it('Supprimer asks first, and cancelling changes nothing', async () => {
      vi.mocked(api.getComments).mockResolvedValue(modPage([c()]));
      renderThread();
      await screen.findByText('Superbe planche');
      await userEvent.click(screen.getByRole('button', { name: 'Actions sur le commentaire de Aya' }));
      await userEvent.click(screen.getByRole('menuitem', { name: 'Supprimer' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Annuler' }));
      expect(api.moderateComment).not.toHaveBeenCalled();
      expect(screen.getByText('Superbe planche')).toBeInTheDocument();
    });

    it('confirming a deletion removes the comment and its replies from the thread', async () => {
      vi.mocked(api.getComments).mockResolvedValue(modPage([c({ replies: [c({ id: 'r1', body: 'Merci' })] })]));
      vi.mocked(api.moderateComment).mockResolvedValue({ id: 'c1', status: 'deleted' });
      renderThread();
      await screen.findByText('Superbe planche');
      await userEvent.click(screen.getAllByRole('button', { name: 'Actions sur le commentaire de Aya' })[0]);
      await userEvent.click(screen.getByRole('menuitem', { name: 'Supprimer' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Supprimer' }));
      expect(api.moderateComment).toHaveBeenCalledWith('c1', 'delete');
      await waitFor(() => expect(screen.queryByText('Superbe planche')).not.toBeInTheDocument());
      expect(screen.queryByText('Merci')).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Commentaires 0' })).toBeInTheDocument();
    });

    it('a failed action toasts and keeps the comment as it was', async () => {
      vi.mocked(api.getComments).mockResolvedValue(modPage([c()]));
      vi.mocked(api.moderateComment).mockRejectedValue({ message: 'Vous ne pouvez pas modérer ce contenu.' });
      renderThread();
      await screen.findByText('Superbe planche');
      await userEvent.click(screen.getByRole('button', { name: 'Actions sur le commentaire de Aya' }));
      await userEvent.click(screen.getByRole('menuitem', { name: 'Masquer' }));
      expect(await screen.findByText('Vous ne pouvez pas modérer ce contenu.')).toBeInTheDocument();
      expect(screen.getByText('Superbe planche')).toBeInTheDocument();
    });
  });
});
