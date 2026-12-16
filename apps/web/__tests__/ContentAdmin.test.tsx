import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminContentItem, AdminContentResponse } from '@encre-et-plume/shared';
import ContentAdmin from '../components/admin/ContentAdmin';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({ adminList: vi.fn(), adminBulk: vi.fn(), adminExportUrl: vi.fn(() => '/export'), setContentStatus: vi.fn() }));
vi.mock('../lib/api', () => api);
const replace = vi.fn();
let search = '';
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }), usePathname: () => '/admin/contenus', useSearchParams: () => new URLSearchParams(search) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const row: AdminContentItem = {
  id: 'w1', type: 'work', title: 'Néon Sutra', path: '/oeuvre/neon-sutra', cover: null, creatorNames: ['Aya Kimura', 'Théo Lambert'], publishedAt: '2026-12-01T10:00:00.000Z',
  state: 'signale', openReports: 2, moderation: null,
};
const revoked: AdminContentItem = { ...row, id: 'w2', title: 'Lames de Brume', path: '/oeuvre/lames-de-brume', creatorNames: ['Lina Morel'], state: 'masque', openReports: 0, moderation: { motif: 'Plagiat', at: '2026-12-10T10:00:00.000Z' } };
const page = (items: AdminContentItem[], total = items.length): AdminContentResponse => ({ items, total, page: 1, size: 25 });
const PARAMS = { q: undefined, sort: undefined, dir: undefined, page: 1, size: 25 };

beforeEach(() => {
  search = '';
  replace.mockReset();
  api.adminList.mockReset().mockResolvedValue(page([row, revoked]));
  api.adminBulk.mockReset().mockResolvedValue({ done: 2, failed: [] });
  api.setContentStatus.mockReset();
});

describe('ContentAdmin (AD-4)', () => {
  it('is a moderation section, open to the rédaction staff too', () => {
    expect(ADMIN_SECTIONS.find((s) => s.href === '/admin/contenus')).toMatchObject({ label: 'Contenus', roles: ['admin', 'maintainer'] });
  });

  it('lists works with their creators and state, works by default', async () => {
    render(<ContentAdmin />);
    expect(await screen.findByRole('link', { name: 'Néon Sutra' })).toHaveAttribute('href', '/oeuvre/neon-sutra');
    expect(api.adminList).toHaveBeenCalledWith('/admin/content', { ...PARAMS, filters: {} });
    expect(screen.getByRole('button', { name: 'Œuvres' })).toHaveAttribute('aria-pressed', 'true');
    const table = screen.getByRole('table');
    expect(within(table).getByText('Aya Kimura, Théo Lambert')).toBeInTheDocument();
    expect(within(table).getByText('Signalé')).toBeInTheDocument();
    expect(within(table).getByText('2 signalements ouverts')).toBeInTheDocument();
    expect(within(table).getByText('Masqué')).toBeInTheDocument();
    expect(within(table).getByText('Motif : Plagiat')).toBeInTheDocument();
  });

  it('the type is a URL key: illustrations are asked from the API, the chip writes it', async () => {
    search = 'type=illustration';
    const user = userEvent.setup();
    render(<ContentAdmin />);
    await screen.findByText('Néon Sutra');
    expect(api.adminList).toHaveBeenCalledWith('/admin/content', { ...PARAMS, filters: { type: ['illustration'] } });
    await user.click(screen.getByRole('button', { name: 'Œuvres' }));
    expect(replace).toHaveBeenCalledWith('/admin/contenus', { scroll: false });
  });

  it('shows « Aucun contenu » for an empty filter', async () => {
    api.adminList.mockResolvedValue(page([]));
    render(<ContentAdmin />);
    expect(await screen.findByText('Aucun contenu')).toBeInTheDocument();
  });

  async function rowMenu(user: ReturnType<typeof userEvent.setup>, n: number, name: string) {
    await user.click((await screen.findAllByRole('button', { name: /Actions/ }))[n]!);
    await user.click(await screen.findByRole('menuitem', { name }));
  }

  it('revokes a row with a motif and restores another after confirming, then refetches', async () => {
    const user = userEvent.setup();
    api.setContentStatus.mockResolvedValue({ id: 'w1', type: 'work', moderation: { motif: 'Spam', at: '2026-12-14T10:00:00.000Z' } });
    render(<ContentAdmin />);
    await rowMenu(user, 0, 'Révoquer, Néon Sutra');
    await user.type(screen.getByLabelText('Motif de la révocation'), 'Spam');
    await user.click(screen.getByRole('button', { name: "Masquer l'œuvre" }));
    expect(api.setContentStatus).toHaveBeenCalledWith('work', 'w1', { action: 'revoke', motif: 'Spam' });
    await waitFor(() => expect(api.adminList).toHaveBeenCalledTimes(2));

    await rowMenu(user, 1, 'Rétablir, Lames de Brume');
    await user.click(await screen.findByRole('button', { name: "Rétablir l'œuvre" }));
    expect(api.setContentStatus).toHaveBeenLastCalledWith('work', 'w2', { action: 'restore' });
  });

  it('bulk « Masquer » needs a reason, sends typed ids, then refetches', async () => {
    const user = userEvent.setup();
    render(<ContentAdmin />);
    await user.click(await screen.findByRole('checkbox', { name: 'Tout sélectionner' }));
    await user.click(screen.getByRole('button', { name: 'Masquer' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Masquer' }));
    expect(await within(dialog).findByText('Ce champ est obligatoire.')).toBeInTheDocument();
    expect(api.adminBulk).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText(/Motif/), 'Plagiat');
    await user.click(within(dialog).getByRole('button', { name: 'Masquer' }));
    expect(api.adminBulk).toHaveBeenCalledWith('/admin/content', { status: 'hidden', reason: 'Plagiat', ids: [{ type: 'work', id: 'w1' }, { type: 'work', id: 'w2' }] });
    await waitFor(() => expect(api.adminList).toHaveBeenCalledTimes(2));
  });

  it('bulk « Rétablir » sends status visible with its reason', async () => {
    const user = userEvent.setup();
    render(<ContentAdmin />);
    await user.click(await screen.findByRole('checkbox', { name: 'Tout sélectionner' }));
    await user.click(screen.getByRole('button', { name: 'Rétablir' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Motif/), 'Erreur');
    await user.click(within(dialog).getByRole('button', { name: 'Rétablir' }));
    expect(api.adminBulk).toHaveBeenCalledWith('/admin/content', expect.objectContaining({ status: 'visible', reason: 'Erreur' }));
  });
});
