import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RedactionDesk from '../components/redaction/RedactionDesk';

const api = vi.hoisted(() => ({ getRedactionOverview: vi.fn() }));
vi.mock('../lib/api', () => api);

const overview = { reportsQueued: 4, worksPublic: 1087, worksNewThisWeek: 6, worksRevoked: 2 };
beforeEach(() => api.getRedactionOverview.mockReset().mockResolvedValue(overview));

describe('RedactionDesk (PE-7)', () => {
  it('Task 23: is the moderation space\'s « Accueil » (h2); the side panel carries the h1 « Modération »', async () => {
    render(<RedactionDesk />);
    expect(screen.getByRole('heading', { level: 2, name: 'Accueil' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    await screen.findByLabelText('Chiffres de la modération');
  });

  it('shows a skeleton, then the figures; the « reste à définir » placeholder is gone', async () => {
    render(<RedactionDesk />);
    expect(screen.getByRole('status', { name: /Chargement/ })).toBeInTheDocument();
    const figures = await screen.findByLabelText('Chiffres de la modération');
    expect(within(figures).getByText('Signalements à traiter').nextElementSibling).toHaveTextContent('4');
    expect(within(figures).getByText('Œuvres en ligne').nextElementSibling).toHaveTextContent('1 087');
    expect(within(figures).getByText('Œuvres en ligne').nextElementSibling).toHaveTextContent('6 cette semaine');
    expect(screen.queryByText(/reste à définir/)).toBeNull();
  });

  it('links to the consoles a maintainer already has', async () => {
    render(<RedactionDesk />);
    const nav = await screen.findByRole('navigation', { name: 'Outils de la modération' });
    expect(within(nav).getByRole('link', { name: /Signalements/ })).toHaveAttribute('href', '/admin/signalements');
    expect(within(nav).getByRole('link', { name: /Contenus/ })).toHaveAttribute('href', '/admin/contenus');
    const appels = within(nav).getByRole('link', { name: /Appels de sanctions/ });
    expect(appels).toHaveAttribute('href', '/admin/appels');
    expect(appels).toHaveTextContent('Trancher les contestations de sanctions');
  });

  it('offers a retry on a terminal failure', async () => {
    api.getRedactionOverview.mockRejectedValueOnce({ statusCode: 403 });
    render(<RedactionDesk />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByLabelText('Chiffres de la modération')).toBeInTheDocument();
  });
});
