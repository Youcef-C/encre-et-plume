import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminContentItem, AdminContentResponse } from '@encre-et-plume/shared';
import ContentAdmin from '../components/admin/ContentAdmin';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({ getAdminContent: vi.fn(), setContentStatus: vi.fn() }));
vi.mock('../lib/api', () => api);
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const row: AdminContentItem = {
  id: 'w1', type: 'work', title: 'Néon Sutra', path: '/oeuvre/neon-sutra', cover: null, creatorNames: ['Aya Kimura', 'Théo Lambert'],
  state: 'signale', openReports: 2, moderation: null,
};
const revoked: AdminContentItem = { ...row, id: 'w2', title: 'Lames de Brume', path: '/oeuvre/lames-de-brume', creatorNames: ['Lina Morel'], state: 'masque', openReports: 0, moderation: { motif: 'Plagiat', at: '2026-12-10T10:00:00.000Z' } };
const page = (items: AdminContentItem[], total = items.length): AdminContentResponse => ({ items, total, page: 1, pageSize: 20 });

beforeEach(() => {
  api.getAdminContent.mockReset().mockResolvedValue(page([row, revoked]));
  api.setContentStatus.mockReset();
});

describe('ContentAdmin (AD-4)', () => {
  it('is a moderation section, open to the rédaction staff too', () => {
    expect(ADMIN_SECTIONS.find((s) => s.href === '/admin/contenus')).toMatchObject({ label: 'Contenus', roles: ['admin', 'maintainer'] });
  });

  it('lists works with their creators and state, « Tous » selected by default', async () => {
    render(<ContentAdmin />);
    expect(await screen.findByRole('link', { name: 'Néon Sutra' })).toHaveAttribute('href', '/oeuvre/neon-sutra');
    expect(api.getAdminContent).toHaveBeenCalledWith({ type: 'work', visibility: 'tous', page: 1 });
    const filter = screen.getByRole('group', { name: 'Filtrer par visibilité' });
    expect(filter).toHaveAttribute('data-oeuvrefilter', 'Tous');
    expect(within(filter).getByRole('button', { name: 'Tous' })).toHaveAttribute('aria-pressed', 'true');
    const table = screen.getByRole('table');
    expect(within(table).getByText('Aya Kimura, Théo Lambert')).toBeInTheDocument();
    expect(within(table).getByText('Signalé')).toBeInTheDocument();
    expect(within(table).getByText('2 signalements ouverts')).toBeInTheDocument();
    expect(within(table).getByText('Masqué')).toBeInTheDocument();
    expect(within(table).getByText('Motif : Plagiat')).toBeInTheDocument();
  });

  it('the filter and the type refetch at once (no « Appliquer »), back to page 1', async () => {
    const user = userEvent.setup();
    render(<ContentAdmin />);
    await screen.findByText('Néon Sutra');
    await user.click(screen.getByRole('button', { name: 'Masqué' }));
    expect(api.getAdminContent).toHaveBeenLastCalledWith({ type: 'work', visibility: 'masque', page: 1 });
    expect(screen.getByRole('group', { name: 'Filtrer par visibilité' })).toHaveAttribute('data-oeuvrefilter', 'Masqué');
    await user.click(screen.getByRole('button', { name: 'Illustrations' }));
    expect(api.getAdminContent).toHaveBeenLastCalledWith({ type: 'illustration', visibility: 'masque', page: 1 });
  });

  it('shows « Aucun contenu » for an empty filter', async () => {
    api.getAdminContent.mockResolvedValue(page([]));
    render(<ContentAdmin />);
    expect(await screen.findByText('Aucun contenu')).toBeInTheDocument();
  });

  it('revokes a row with a motif and restores another after confirming, then refetches', async () => {
    const user = userEvent.setup();
    api.setContentStatus.mockResolvedValue({ id: 'w1', type: 'work', moderation: { motif: 'Spam', at: '2026-12-14T10:00:00.000Z' } });
    render(<ContentAdmin />);
    await user.click(await screen.findByRole('button', { name: 'Révoquer, Néon Sutra' }));
    await user.type(screen.getByLabelText('Motif de la révocation'), 'Spam');
    await user.click(screen.getByRole('button', { name: "Masquer l'œuvre" }));
    expect(api.setContentStatus).toHaveBeenCalledWith('work', 'w1', { action: 'revoke', motif: 'Spam' });
    await waitFor(() => expect(api.getAdminContent).toHaveBeenCalledTimes(2));

    await user.click(screen.getByRole('button', { name: 'Rétablir, Lames de Brume' }));
    await user.click(await screen.findByRole('button', { name: "Rétablir l'œuvre" }));
    expect(api.setContentStatus).toHaveBeenLastCalledWith('work', 'w2', { action: 'restore' });
  });
});
