import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import userEvent from '@testing-library/user-event';
import type { AdminArticle } from '@encre-et-plume/shared';
import ArticlesAdmin from '../components/admin/ArticlesAdmin';
import ArticleEditor from '../components/admin/ArticleEditor';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({
  adminList: vi.fn(), adminExportUrl: vi.fn(() => '/export'),
  getMyContests: vi.fn(), getAdminArticles: vi.fn(), getAdminArticle: vi.fn(), getAdminContests: vi.fn(), previewArticle: vi.fn(), createArticle: vi.fn(),
  updateArticle: vi.fn(), publishArticle: vi.fn(), unpublishArticle: vi.fn(), rejectArticle: vi.fn(), deleteArticle: vi.fn(),
}));
vi.mock('../lib/api', () => api);
const role = vi.hoisted(() => ({ effectiveRole: 'maintainer' }));
vi.mock('../lib/role', () => ({ useEffectiveRole: () => role }));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: { displayName: 'Staff' } }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), usePathname: () => '/admin/articles', useSearchParams: () => new URLSearchParams() }));
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock('../components/UploadControl', () => ({ default: () => null }));

const art = (over: Partial<AdminArticle> = {}): AdminArticle => ({
  id: 'ar1', title: 'Le concours est ouvert', category: 'concours', status: 'draft', rejected: false, author: { id: 'u1', displayName: 'Rédaction' }, contest: null,
  publishedAt: null, scheduledAt: null, updatedAt: '2026-12-10T10:00:00.000Z', body: '<p>Texte</p>', coverImage: null, readMinutes: 1, rejectionReason: null, events: [], ...over,
});

beforeEach(() => {
  role.effectiveRole = 'maintainer';
  Object.values(api).forEach((m) => m.mockReset());
  api.adminList.mockResolvedValue({ items: [art(), art({ id: 'ar2', title: 'Programmé', status: 'scheduled', scheduledAt: '2026-12-20T10:00:00.000Z' })], total: 2, page: 1, size: 25 });
  api.getAdminContests.mockResolvedValue({ items: [], nextCursor: null });
  api.previewArticle.mockResolvedValue({ bodyHtml: '<p><strong>ok</strong></p>', readMinutes: 1 });
});

describe('Articles admin (AD-8)', () => {
  it('is a staff section', () => {
    expect(ADMIN_SECTIONS.find((s) => s.href === '/admin/articles')).toMatchObject({ label: 'Actualités', roles: ['admin', 'maintainer'] });
  });

  it('lists articles with their state, and says « Aucun article » when empty', async () => {
    render(<ArticlesAdmin />);
    expect(await screen.findByText('Le concours est ouvert')).toBeInTheDocument();
    expect(api.adminList).toHaveBeenCalledWith('/admin/articles', { q: undefined, sort: undefined, dir: undefined, page: 1, size: 25, filters: {} });
    expect(screen.getByRole('link', { name: 'Exporter' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Auteur/ })).toBeInTheDocument();
    api.adminList.mockResolvedValue({ items: [], total: 0, page: 1, size: 25 });
    render(<ArticlesAdmin />);
    expect(await screen.findByText('Aucun article')).toBeInTheDocument();
  });

  it('the editor previews through the server renderer and publishes (saving first)', async () => {
    api.getAdminArticle.mockResolvedValue(art());
    api.updateArticle.mockResolvedValue(art());
    api.publishArticle.mockResolvedValue(art({ status: 'published' }));
    render(<ArticleEditor id="ar1" />);
    await waitFor(() => expect(api.previewArticle).toHaveBeenCalledWith('<p>Texte</p>'));
    expect(await screen.findByText('ok', { selector: '.ep-news-body strong' })).toBeInTheDocument(); // the preview reads like the public page
    await userEvent.click(await screen.findByRole('button', { name: 'Publier' }));
    await waitFor(() => expect(api.publishArticle).toHaveBeenCalledWith('ar1', undefined));
    expect(api.updateArticle).toHaveBeenCalled();
  });

  it('the body is written in the rich text editor, and a save sends its HTML', async () => {
    api.getAdminArticle.mockResolvedValue(art());
    api.updateArticle.mockResolvedValue(art());
    render(<ArticleEditor id="ar1" />);
    const box = await screen.findByRole('textbox', { name: "Corps de l'article" });
    expect(screen.queryByRole('button', { name: 'Titre H2' })).toBeNull(); // the old Markdown toolbar is gone
    const editor = (box as HTMLElement & { editor: Editor }).editor;
    act(() => void editor.commands.selectAll());
    await userEvent.click(screen.getByRole('button', { name: 'Gras' }));
    await userEvent.click(screen.getByRole('button', { name: 'Brouillon' }));
    await waitFor(() => expect(api.updateArticle).toHaveBeenCalledWith('ar1', expect.objectContaining({ body: '<p><strong>Texte</strong></p>' })));
    await waitFor(() => expect(api.previewArticle).toHaveBeenLastCalledWith('<p><strong>Texte</strong></p>'));
  });

  it('only an admin sees Approuver and Refuser on a pending article; a maintainer sees neither', async () => {
    api.getAdminArticle.mockResolvedValue(art({ status: 'pending_review' }));
    const { unmount } = render(<ArticleEditor id="ar1" />);
    await screen.findByText(/En attente/);
    expect(screen.queryByRole('button', { name: 'Approuver et publier' })).toBeNull();
    unmount();
    role.effectiveRole = 'admin';
    render(<ArticleEditor id="ar1" />);
    expect(await screen.findByRole('button', { name: 'Approuver et publier' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Refuser' }));
    expect(await screen.findByText('Indiquez le motif du refus.')).toBeInTheDocument();
    expect(api.rejectArticle).not.toHaveBeenCalled();
  });

  it('flags a refused draft in the list', async () => {
    api.adminList.mockResolvedValue({ items: [art({ rejected: true, rejectionReason: 'Hors sujet' })], total: 1, page: 1, size: 25 });
    render(<ArticlesAdmin mode="editor" />);
    expect(await screen.findByText('Refusé')).toBeInTheDocument();
    // A publisher sorts and filters their own articles but never exports.
    expect(screen.queryByRole('link', { name: 'Exporter' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /Auteur/ })).toBeNull();
    expect(screen.getByRole('link', { name: /Le concours est ouvert/ })).toHaveAttribute('href', '/espace-editeur/actualites/ar1');
  });

  it("Task 23: the publisher space lists the viewer's own articles (an admin there sees theirs, not the whole console)", async () => {
    render(<ArticlesAdmin mode="editor" />);
    await waitFor(() => expect(api.adminList).toHaveBeenCalledWith('/admin/articles', expect.objectContaining({ filters: { mine: ['true'] } })));
  });

  it("the editor mode shows the refusal reason, an Annuler link, and neither Publier nor a schedule", async () => {
    role.effectiveRole = 'editor';
    api.getMyContests.mockResolvedValue({ items: [{ id: 'c1', title: 'Prix Kodama', theme: 'Premiers pas', prizes: ['1re place : un contrat'], deadline: '2027-03-01T00:00:00.000Z' }], nextCursor: 'c1' });
    api.getAdminArticle.mockResolvedValue(art({ rejected: true, rejectionReason: 'Hors sujet', contest: { id: 'c1', title: 'Prix Kodama' } }));
    render(<ArticleEditor id="ar1" mode="editor" />);
    expect(await screen.findByText('Refusé : Hors sujet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Envoyer pour approbation' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Annuler' })).toHaveAttribute('href', '/espace-editeur/actualites');
    expect(screen.queryByRole('button', { name: 'Publier' })).toBeNull();
    expect(screen.queryByLabelText('Publication programmée')).toBeNull();
    expect(api.getMyContests).toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Voir plus de concours' })).toBeInTheDocument();
    expect(await screen.findByText('Voir le concours →')).toBeInTheDocument(); // the preview carries the CONCOURS LIÉ sidebar
    expect(screen.getByRole('link', { name: /Voir le concours/ })).toHaveAttribute('href', '/espace-editeur/concours/c1');
  });

  it('Task 23 polish: an admin saving from the publisher space gets the console\'s draft wording (the API keeps a staff draft)', async () => {
    role.effectiveRole = 'admin';
    api.getMyContests.mockResolvedValue({ items: [], nextCursor: null });
    api.getAdminArticle.mockResolvedValue(art({ contest: { id: 'c1', title: 'Prix Kodama' } }));
    api.updateArticle.mockResolvedValue(art());
    render(<ArticleEditor id="ar1" mode="editor" />);
    const save = await screen.findByRole('button', { name: 'Brouillon' });
    expect(screen.queryByRole('button', { name: 'Envoyer pour approbation' })).toBeNull();
    await userEvent.setup().click(save);
    expect(await screen.findByText('Brouillon enregistré.')).toBeInTheDocument();
    expect(screen.queryByText('Article envoyé pour approbation.')).toBeNull();
  });

  it('the staff preview links the linked contest to the admin page', async () => {
    role.effectiveRole = 'admin';
    api.getAdminArticle.mockResolvedValue(art({ contest: { id: 'c1', title: 'Prix Kodama' } }));
    api.getAdminContests.mockResolvedValue({ items: [{ id: 'c1', title: 'Prix Kodama', theme: 'Premiers pas', prizes: ['1re place'], deadline: '2027-03-01T00:00:00.000Z' }], nextCursor: null });
    render(<ArticleEditor id="ar1" />);
    expect(await screen.findByRole('link', { name: /Voir le concours/ })).toHaveAttribute('href', '/admin/concours/c1');
  });

  it('labels the sanction appeals section', () => {
    expect(ADMIN_SECTIONS.find((x) => x.href === '/admin/appels')?.label).toBe('Appels de sanctions');
  });
});
