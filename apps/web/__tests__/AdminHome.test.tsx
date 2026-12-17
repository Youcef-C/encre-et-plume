import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AdminOverview } from '@encre-et-plume/shared';
import AdminHome from '../components/admin/AdminHome';
import AdminPage from '../app/admin/page';

const api = vi.hoisted(() => ({ getAdminOverview: vi.fn() }));
vi.mock('../lib/api', () => api);

const full: AdminOverview = { reportsToHandle: 4, ticketsOpen: 3, appealsPending: 5, contestsPending: 6, articlesPending: 2, editorsPending: 7, failedJobs: 1, refundRequests: 8, disputes: 9 };
beforeEach(() => api.getAdminOverview.mockReset());

describe('AdminHome', () => {
  it('shows one linked card per count for an admin', async () => {
    api.getAdminOverview.mockResolvedValue(full);
    render(<AdminHome />);
    const hrefs = ['/admin/signalements?status=a_traiter', '/admin/assistance?status=new,open', '/admin/appels?status=pending', '/admin/concours?state=pending', '/admin/articles?status=pending_review', '/admin/comptes-editeurs?status=pending', '/admin/queues', '/admin/finances/remboursements?status=pending', '/admin/finances/litiges?status=open'];
    const links = await screen.findAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual(hrefs);
    expect(screen.getByRole('link', { name: /Signalements à traiter\s*4/ })).toBeInTheDocument();
  });

  it('shows only the maintainer counts', async () => {
    api.getAdminOverview.mockResolvedValue({ ...full, editorsPending: null, failedJobs: null, refundRequests: null, disputes: null });
    render(<AdminHome />);
    expect(await screen.findAllByRole('link')).toHaveLength(5);
    expect(screen.queryByText('Tâches en échec')).not.toBeInTheDocument();
  });

  it('lays the cards out on equal tracks, every card the same size', async () => {
    api.getAdminOverview.mockResolvedValue(full);
    render(<AdminHome />);
    const links = await screen.findAllByRole('link');
    const list = screen.getByRole('list', { name: 'À traiter' });
    // auto-fill keeps a short last row at the same card width; 1fr rows give every row the tallest card's height.
    expect(list.style.gridTemplateColumns).toBe('repeat(auto-fill, minmax(220px, 1fr))');
    expect(list.style.gridAutoRows).toBe('1fr');
    for (const link of links) {
      expect(link.style.height).toBe('100%');
      expect(link.style.minHeight).toBe('112px');
      expect(link.style.display).toBe('flex');
    }
  });

  it('the /admin page renders the home instead of redirecting', async () => {
    api.getAdminOverview.mockResolvedValue(full);
    render(<AdminPage />);
    expect(await screen.findByRole('heading', { name: 'Accueil' })).toBeInTheDocument();
  });
});
