import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminUserDetail } from '@encre-et-plume/shared';
import type { AccountSummary } from '@encre-et-plume/shared';
import UserDetailAdmin from '../components/admin/UserDetailAdmin';
import { SessionContext } from '../lib/session';

const api = vi.hoisted(() => ({
  getAdminUserDetail: vi.fn(),
  getFinanceUserSummary: vi.fn(),
  getUserSanctions: vi.fn(),
  bulkUsers: vi.fn(),
  changeUserRole: vi.fn(),
  liftSanction: vi.fn(),
  resendUserVerificationEmail: vi.fn(),
  startViewAs: vi.fn(),
}));
vi.mock('../lib/api', () => api);
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/admin/utilisateurs/u1', useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
// The Journal tab embeds the AD-1 person log table (covered in ActionLog.test.tsx); here only that it gets this person's id.
vi.mock('../components/admin/ActionLogAdmin', () => ({ PersonActionLog: ({ id, embedded }: { id: string; embedded?: boolean }) => <p>Journal de la personne {id}{embedded ? ' (intégré)' : ''}</p> }));

const USER: AdminUserDetail = {
  id: 'u1', displayName: 'Yuki Moreau', email: 'yuki@example.com', role: 'utilisateur', slug: 'yuki', avatarUrl: null, createdAt: '2026-01-01T00:00:00.000Z',
  status: 'suspended', emailVerified: true, publisherVerified: false, worksPublished: 1, reportsOpen: 2, sanctionTypes: ['suspension'], banReason: null, bannedAt: null, suspendedUntil: '2026-12-31T10:00:00.000Z',
  emailVerifiedAt: '2026-01-02T00:00:00.000Z',
  activeSanctions: [{ id: 's1', type: 'suspension', reason: 'Spam', endsAt: '2026-12-31T10:00:00.000Z' }],
  counts: { worksPublished: 1, projects: 1, followers: 7, reportsFiled: 3, reportsReceived: 5, sanctions: 4 },
  works: [{ id: 'w1', title: 'Kuro', slug: 'kuro', publishedAt: '2026-02-01T00:00:00.000Z' }],
  projects: [{ id: 'p1', title: 'Brouillon', slug: 'brouillon' }],
};

beforeEach(() => {
  api.getAdminUserDetail.mockReset().mockResolvedValue(USER);
  api.getFinanceUserSummary.mockReset().mockResolvedValue({
    person: { id: 'u1', displayName: 'Yuki Moreau', email: 'yuki@example.com' },
    payments: { count: 2, totalCents: 2500, refundedCents: 0 },
    donations: { count: 1, totalCents: 500 },
    balance: { availableCents: 1250, pendingCents: 300 },
  });
});

const open = async (tab: string) => {
  render(<UserDetailAdmin id="u1" />);
  await screen.findByRole('heading', { name: 'Yuki Moreau' });
  await userEvent.click(screen.getByRole('tab', { name: tab }));
};

describe('Task 25: « Voir en tant que » from the user page header', () => {
  const as = (account: Partial<AccountSummary>) =>
    render(
      <SessionContext.Provider value={{ account: account as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <UserDetailAdmin id="u1" />
      </SessionContext.Provider>,
    );

  it('an admin starts it from the header', async () => {
    const realLocation = window.location;
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, assign } });
    try {
      api.startViewAs.mockReset().mockResolvedValue(undefined);
      as({ id: 'a', role: 'admin' });
      await userEvent.click(await screen.findByRole('button', { name: 'Voir en tant que' }));
      expect(api.startViewAs).toHaveBeenCalledWith('u1');
      expect(assign).toHaveBeenCalledWith('/');
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
    }
  });

  it('is hidden on an admin account and on one’s own page', async () => {
    api.getAdminUserDetail.mockResolvedValue({ ...USER, role: 'admin' });
    const { unmount } = as({ id: 'a', role: 'admin' });
    await screen.findByRole('heading', { name: 'Yuki Moreau' });
    expect(screen.queryByRole('button', { name: 'Voir en tant que' })).not.toBeInTheDocument();
    unmount();
    api.getAdminUserDetail.mockResolvedValue(USER);
    as({ id: 'u1', role: 'admin' });
    await screen.findByRole('heading', { name: 'Yuki Moreau' });
    expect(screen.queryByRole('button', { name: 'Voir en tant que' })).not.toBeInTheDocument();
  });
});

describe('UserDetailAdmin', () => {
  it('shows the identity, the status and the actions in the header', async () => {
    render(<UserDetailAdmin id="u1" />);
    expect(await screen.findByRole('heading', { name: 'Yuki Moreau' })).toBeInTheDocument();
    expect(screen.getByText('yuki@example.com')).toBeInTheDocument();
    expect(screen.getByText('Suspendu')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Suspension jusqu/ })).toBeInTheDocument();
    for (const a of ['Changer le rôle', 'Avertir', 'Suspendre', 'Bannir', 'Lever la sanction']) expect(screen.getByRole('button', { name: a })).toBeInTheDocument();
  });

  // Final review B-I2: the same safe dialog as the users table row action, never the bulk one (« Membre » preselected).
  it('« Changer le rôle » preselects the current role, keeps Confirmer disabled until it changes, offers Admin', async () => {
    api.changeUserRole.mockReset().mockResolvedValue({});
    api.getAdminUserDetail.mockResolvedValue({ ...USER, role: 'editor' });
    const user = userEvent.setup();
    render(<UserDetailAdmin id="u1" />);
    await user.click(await screen.findByRole('button', { name: 'Changer le rôle' }));
    const dialog = await screen.findByRole('dialog', { name: 'Changer le rôle' });
    const select = within(dialog).getByRole('combobox', { name: 'Nouveau rôle de Yuki Moreau' });
    expect(select).toHaveTextContent('Édition');
    expect(within(dialog).getByRole('button', { name: 'Confirmer' })).toBeDisabled();
    expect(within(dialog).queryByText(/de la sélection/)).toBeNull();
    await user.click(select);
    expect(await screen.findByRole('option', { name: 'Admin' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Membre' }));
    expect(within(dialog).getByRole('button', { name: 'Confirmer' })).toHaveClass('ep-btn-danger'); // lowering
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(api.changeUserRole).toHaveBeenCalledWith('u1', 'utilisateur'));
    expect(api.bulkUsers).not.toHaveBeenCalled();
    await waitFor(() => expect(api.getAdminUserDetail).toHaveBeenCalledTimes(2)); // the page re-reads the person
  });

  it('« Compte introuvable » only for a 404; any other failure says so with « Réessayer »', async () => {
    api.getAdminUserDetail.mockRejectedValue({ statusCode: 404, message: 'Compte introuvable.' });
    const { unmount } = render(<UserDetailAdmin id="u1" />);
    expect(await screen.findByText('Compte introuvable.')).toBeInTheDocument();
    unmount();
    api.getAdminUserDetail.mockReset().mockRejectedValueOnce({ statusCode: 403, message: 'Interdit' }).mockResolvedValue(USER);
    render(<UserDetailAdmin id="u1" />);
    expect(await screen.findByText('Une erreur est survenue. Veuillez réessayer.')).toBeInTheDocument();
    expect(screen.queryByText('Compte introuvable.')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('heading', { name: 'Yuki Moreau' })).toBeInTheDocument();
  });

  it('has the seven tabs and moves between them with the arrow keys', async () => {
    render(<UserDetailAdmin id="u1" />);
    await screen.findByRole('heading', { name: 'Yuki Moreau' });
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Aperçu', 'Sanctions', 'Œuvres et projets', 'Signalements', 'Finances', 'Journal', 'Messages']);
    screen.getByRole('tab', { name: 'Aperçu' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Sanctions' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: 'Sanctions' })).toHaveAttribute('aria-selected', 'true');
  });

  it('Œuvres et projets: only a published work links out; an unpublished work and the private studio stay plain text', async () => {
    api.getAdminUserDetail.mockResolvedValue({ ...USER, works: [...USER.works, { id: 'w2', title: 'Brouillon de Kuro', slug: 'brouillon-kuro', publishedAt: null }] });
    await open('Œuvres et projets');
    expect(screen.getByRole('link', { name: 'Kuro' })).toHaveAttribute('href', '/oeuvre/kuro');
    expect(screen.getByText('Brouillon de Kuro')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Brouillon de Kuro' })).not.toBeInTheDocument();
    expect(screen.getByText('Brouillon')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Brouillon' })).not.toBeInTheDocument();
  });

  it('Aperçu: links to the public profile', async () => {
    render(<UserDetailAdmin id="u1" />);
    expect(await screen.findByRole('link', { name: 'Voir le profil public' })).toHaveAttribute('href', '/yuki');
  });

  it('Aperçu: the public profile link is gone once the account is banned (its profile 404s)', async () => {
    api.getAdminUserDetail.mockResolvedValue({ ...USER, status: 'banned', bannedAt: '2026-12-01T10:00:00.000Z', banReason: 'Spam' });
    render(<UserDetailAdmin id="u1" />);
    await screen.findByRole('heading', { name: 'Yuki Moreau' });
    expect(screen.queryByRole('link', { name: 'Voir le profil public' })).not.toBeInTheDocument();
  });

  it('Signalements links to the target and reporter filters', async () => {
    await open('Signalements');
    expect(screen.getByRole('link', { name: /reçus/ })).toHaveAttribute('href', '/admin/signalements?target=u1');
    expect(screen.getByRole('link', { name: /faits/ })).toHaveAttribute('href', '/admin/signalements?reporter=u1');
  });

  it('Journal shows the per-person log', async () => {
    await open('Journal');
    expect(await screen.findByText('Journal de la personne u1 (intégré)')).toBeInTheDocument();
  });

  it('Messages links to the person conversations', async () => {
    await open('Messages');
    expect(screen.getByRole('link', { name: /conversations/ })).toHaveAttribute('href', '/admin/messages/personne/u1');
  });

  it('Finances shows the summary and links to the finance page', async () => {
    await open('Finances');
    expect(await screen.findByText('12,50 €')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /finances/ })).toHaveAttribute('href', '/admin/finances/utilisateurs/u1');
  });
});
