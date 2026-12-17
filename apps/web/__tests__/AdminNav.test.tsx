import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let role = 'admin';
let path = '/admin/utilisateurs';
vi.mock('next/navigation', () => ({ usePathname: () => path }));
vi.mock('../lib/role', () => ({ useEffectiveRole: () => ({ effectiveRole: role }) }));
vi.mock('../lib/api', () => ({
  getAdminReportCounts: () => Promise.resolve({ a_traiter: 3 }),
  getAdminEditorAccountCounts: () => Promise.resolve({ pending: 2 }),
  getAdminContestCounts: () => Promise.resolve({ pending: 0 }),
}));
vi.mock('../components/StaffGate', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import StaffSpaceShell from '../components/staff/StaffSpaceShell';

// Task 23: the admin sections now live in the shared staff panel.
const AdminNav = () => <StaffSpaceShell space="admin">{null}</StaffSpaceShell>;
import AdminLayout from '../app/admin/layout';

beforeEach(() => {
  role = 'admin';
  path = '/admin/utilisateurs';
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

  it('badge items link to their filtered queue, the others stay plain', async () => {
    render(<AdminNav />);
    expect(await screen.findByRole('link', { name: /Signalements/ })).toHaveAttribute('href', '/admin/signalements?status=a_traiter');
    expect(screen.getByRole('link', { name: /Concours/ })).toHaveAttribute('href', '/admin/concours?state=pending');
    expect(screen.getByRole('link', { name: /Comptes éditeurs/ })).toHaveAttribute('href', '/admin/comptes-editeurs?status=pending');
    expect(screen.getByRole('link', { name: 'Utilisateurs' })).toHaveAttribute('href', '/admin/utilisateurs');
  });

  it('a badged section stays current when its link carries a query string', () => {
    path = '/admin/signalements';
    render(<AdminNav />);
    expect(screen.getByRole('link', { name: /Signalements/ })).toHaveAttribute('aria-current', 'page');
  });
});

describe('admin layout', () => {
  it('Task 23: keeps the h1 (« Administration » for an admin) and no longer caps the content width', async () => {
    const { container } = render(<AdminLayout>contenu</AdminLayout>);
    expect(screen.getByRole('heading', { level: 1, name: 'Administration' })).toBeInTheDocument();
    const shell = container.querySelector('.adm-shell') as HTMLElement;
    expect(shell.style.maxWidth).toBe('');
    expect(shell.querySelector('.adm-content')).toHaveTextContent('contenu');
    await screen.findByRole('link', { name: /Signalements 3/ });
  });
});
