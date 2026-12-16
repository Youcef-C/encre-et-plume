import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let role = 'admin';
vi.mock('next/navigation', () => ({ usePathname: () => '/admin/utilisateurs' }));
vi.mock('../lib/role', () => ({ useEffectiveRole: () => ({ effectiveRole: role }) }));
vi.mock('../lib/api', () => ({
  getAdminReportCounts: () => Promise.resolve({ a_traiter: 3 }),
  getAdminEditorAccountCounts: () => Promise.resolve({ pending: 2 }),
  getAdminContestCounts: () => Promise.resolve({ pending: 0 }),
}));
vi.mock('../components/StaffGate', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import AdminNav from '../components/admin/AdminNav';
import AdminLayout from '../app/admin/layout';

beforeEach(() => {
  role = 'admin';
});

describe('AdminNav', () => {
  it('is a labelled landmark with the current section marked', () => {
    render(<AdminNav />);
    const nav = screen.getByRole('navigation', { name: 'Sections de l’administration' });
    expect(within(nav).getByRole('link', { name: 'Utilisateurs' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Signalements' })).not.toHaveAttribute('aria-current');
    expect(within(nav).getByRole('button', { name: /Sections : Utilisateurs/ })).toBeInTheDocument();
  });

  it('hides the admin-only sections from a maintainer', () => {
    role = 'maintainer';
    render(<AdminNav />);
    expect(screen.getByRole('link', { name: 'Signalements' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Utilisateurs' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Finances' })).toBeNull();
  });

  it('still shows the pending badges', async () => {
    render(<AdminNav />);
    expect(await screen.findByRole('link', { name: /Signalements 3/ })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Comptes éditeurs 2/ })).toBeInTheDocument();
  });
});

describe('admin layout', () => {
  it('keeps the h1 and no longer caps the content width', async () => {
    const { container } = render(<AdminLayout>contenu</AdminLayout>);
    expect(screen.getByRole('heading', { level: 1, name: 'Administration & modération' })).toBeInTheDocument();
    const shell = container.querySelector('.adm-shell') as HTMLElement;
    expect(shell.style.maxWidth).toBe('');
    expect(shell.querySelector('.adm-content')).toHaveTextContent('contenu');
    await screen.findByRole('link', { name: /Signalements 3/ });
  });
});
