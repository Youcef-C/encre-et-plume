import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RedactionDesk from '../components/redaction/RedactionDesk';

const api = vi.hoisted(() => ({ getRedactionOverview: vi.fn() }));
vi.mock('../lib/api', () => api);

const overview = { reportsQueued: 4, worksPublic: 1087, worksNewThisWeek: 6, worksRevoked: 2 };
beforeEach(() => api.getRedactionOverview.mockReset().mockResolvedValue(overview));

describe('RedactionDesk (PE-7)', () => {
  it('Task 22: is titled « Espace modération » under the « Modération » eyebrow', () => {
    render(<RedactionDesk />);
    expect(screen.getByRole('heading', { level: 1, name: 'Espace modération' })).toBeInTheDocument();
    expect(screen.getByText('Modération', { exact: true })).toBeInTheDocument();
  });

  it('shows a skeleton, then the figures and the placeholder note', async () => {
    render(<RedactionDesk />);
    expect(screen.getByRole('status', { name: /Chargement/ })).toBeInTheDocument();
    const figures = await screen.findByLabelText('Chiffres de la modération');
    expect(within(figures).getByText('Signalements à traiter').nextElementSibling).toHaveTextContent('4');
    expect(within(figures).getByText('Œuvres en ligne').nextElementSibling).toHaveTextContent('1 087');
    expect(within(figures).getByText('Œuvres en ligne').nextElementSibling).toHaveTextContent('6 cette semaine');
    expect(screen.getByText(/reste à définir/)).toBeInTheDocument();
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
