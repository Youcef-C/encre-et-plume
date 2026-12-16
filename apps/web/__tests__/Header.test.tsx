import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionContext } from '../lib/session';
import type { AccountSummary, ThemePreference } from '@encre-et-plume/shared';
import type { UnreadCounts } from '@encre-et-plume/shared';
import { RoleSimulationProvider } from '../lib/role';
import { UnreadContext, UnreadCountsContext } from '../lib/unread';
import { ThemeContext } from '../lib/theme';
import Header from '../components/Header';
import { usePathname } from 'next/navigation';

// next/link renders as an anchor in test env (jsdom)
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

// next/navigation: usePathname defaults to '/'
vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/'),
}));

const mockAccount: AccountSummary = {
  id: 'c1',
  displayName: 'Yuki Moreau',
  email: 'yuki@example.com',
  role: 'utilisateur',
  verified: false,
  emailVerified: true,
  slug: 'yuki-moreau',
  avatar: null,
  createdAt: new Date().toISOString(),
  preferences: { theme: 'system', dmPolicy: 'requests' },
  needsCguReconsent: false,
  onboarded: false,
  isAdult: true,
};

function renderHeader(
  opts: { account: AccountSummary | null; loading?: boolean; logout?: () => Promise<void> } = {
    account: null,
  },
  unreadCount = 0,
  themeCtx?: { theme: ThemePreference; setTheme: (t: ThemePreference) => void }
) {
  const mockLogout = opts.logout ?? vi.fn().mockResolvedValue(undefined);
  const ctx = themeCtx ?? { theme: 'system' as ThemePreference, setTheme: vi.fn() };
  return render(
    <ThemeContext.Provider value={ctx}>
      <UnreadContext.Provider value={unreadCount}>
        <SessionContext.Provider
          value={{
            account: opts.account,
            loading: opts.loading ?? false,
            refresh: vi.fn(),
            logout: mockLogout,
          }}
        >
          <RoleSimulationProvider>
            <Header />
          </RoleSimulationProvider>
        </SessionContext.Provider>
      </UnreadContext.Provider>
    </ThemeContext.Provider>
  );
}

// Reset pathname mock before each test so test isolation is maintained
beforeEach(() => {
  vi.mocked(usePathname).mockReturnValue('/');
});

describe('Header', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows "Se connecter" link when logged out', () => {
    renderHeader({ account: null });
    const link = screen.getByRole('link', { name: /se connecter/i });
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute('href', '/connexion');
  });

  it('does not show "Se connecter" when logged in', () => {
    renderHeader({ account: mockAccount });
    expect(screen.queryByRole('link', { name: /se connecter/i })).not.toBeInTheDocument();
  });

  it('shows avatar button with display name label when logged in', () => {
    renderHeader({ account: mockAccount });
    expect(
      screen.getByRole('button', { name: /menu de yuki moreau/i })
    ).toBeInTheDocument();
  });

  it('opens dropdown with "Déconnexion" button when avatar clicked', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });

    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));

    expect(await screen.findByRole('menuitem', { name: /déconnexion/i })).toBeInTheDocument();
  });

  it('PE-4: the account menu leads to « Mes contrats »', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));
    expect(await screen.findByRole('menuitem', { name: 'Mes contrats' })).toHaveAttribute('href', '/contrats');
  });

  it('calls logout and closes menu when "Déconnexion" clicked', async () => {
    const mockLogout = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderHeader({ account: mockAccount, logout: mockLogout });

    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));
    await user.click(await screen.findByRole('menuitem', { name: /déconnexion/i }));

    await waitFor(() => expect(mockLogout).toHaveBeenCalledOnce());
    // Menu should be closed
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('shows logo link to home', () => {
    renderHeader({ account: null });
    const logo = screen.getByRole('link', { name: /encre & plume/i });
    expect(logo).toHaveAttribute('href', '/');
  });
});

describe('Header — role-gated links', () => {
  beforeEach(() => vi.clearAllMocks());

  async function openMenu(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));
  }

  it('shows "Espace édition" link only for editor role', async () => {
    const user = userEvent.setup();
    renderHeader({ account: { ...mockAccount, role: 'editor', verified: true } });
    await openMenu(user);
    expect(await screen.findByRole('menuitem', { name: /espace édition/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /espace modération/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /panneau admin/i })).not.toBeInTheDocument();
    // PE-4: editors propose contracts from their space; « Mes contrats » is the talent side.
    expect(screen.queryByRole('menuitem', { name: 'Mes contrats' })).not.toBeInTheDocument();
  });

  it('hides "Espace édition" from an editor the admin has not verified yet', async () => {
    const user = userEvent.setup();
    renderHeader({ account: { ...mockAccount, role: 'editor', verified: false } });
    await openMenu(user);
    expect(screen.queryByRole('menuitem', { name: /espace édition/i })).not.toBeInTheDocument();
  });

  it('shows "Espace modération" link only for maintainer role', async () => {
    const user = userEvent.setup();
    renderHeader({ account: { ...mockAccount, role: 'maintainer' } });
    await openMenu(user);
    expect(await screen.findByRole('menuitem', { name: /espace modération/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /espace édition/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /panneau admin/i })).not.toBeInTheDocument();
  });

  it('Task 22: an admin holds every staff power, so sees all three staff spaces', async () => {
    const user = userEvent.setup();
    renderHeader({ account: { ...mockAccount, role: 'admin' } });
    await openMenu(user);
    expect(await screen.findByRole('menuitem', { name: /panneau admin/i })).toHaveAttribute('href', '/admin');
    expect(screen.getByRole('menuitem', { name: /espace édition/i })).toHaveAttribute('href', '/espace-editeur');
    expect(screen.getByRole('menuitem', { name: /espace modération/i })).toHaveAttribute('href', '/espace-redaction');
  });

  it('shows no role-gated links for utilisateur', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    expect(screen.queryByRole('menuitem', { name: /espace édition/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /espace modération/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /panneau admin/i })).not.toBeInTheDocument();
  });
});

describe('Header — demo role switcher', () => {
  beforeEach(() => vi.clearAllMocks());

  async function openMenu(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));
  }

  it('shows demo switcher section in dropdown', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    expect(screen.getByText(/mode démo/i)).toBeInTheDocument();
  });

  it('is absent when the build turns demo roles off (deployed builds)', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEMO_ROLES', '0');
    try {
      const user = userEvent.setup();
      renderHeader({ account: mockAccount });
      await openMenu(user);
      expect(screen.queryByText(/mode démo/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: /changer de rôle/i })).not.toBeInTheDocument();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('clicking "Admin" switcher reveals "Panneau admin" link', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    await user.click(screen.getByRole('button', { name: /^admin$/i }));
    expect(await screen.findByRole('menuitem', { name: /panneau admin/i })).toBeInTheDocument();
  });

  it('a real admin simulating « Modération » sees only the moderation space (the switcher still works as before)', async () => {
    const user = userEvent.setup();
    renderHeader({ account: { ...mockAccount, role: 'admin' } });
    await openMenu(user);
    await user.click(screen.getByRole('button', { name: /^modération$/i }));
    expect(await screen.findByRole('menuitem', { name: /espace modération/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /panneau admin/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /espace édition/i })).not.toBeInTheDocument();
  });

  it('clicking "Membre" switcher hides all gated links', async () => {
    const user = userEvent.setup();
    renderHeader({ account: { ...mockAccount, role: 'admin' } });
    await openMenu(user);
    // Start as admin → "Panneau admin" visible
    expect(await screen.findByRole('menuitem', { name: /panneau admin/i })).toBeInTheDocument();
    // Switch to Lecteur
    await user.click(screen.getByRole('button', { name: /^membre$/i }));
    expect(screen.queryByRole('menuitem', { name: /panneau admin/i })).not.toBeInTheDocument();
  });

  it('demo switcher buttons are labelled and keyboard-accessible', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);

    const group = screen.getByRole('group', { name: /changer de rôle/i });
    expect(group).toBeInTheDocument();

    // All four switcher buttons are present and focusable
    const lecteur = screen.getByRole('button', { name: /^membre$/i });
    const redacteur = screen.getByRole('button', { name: /^modération$/i });
    const editeur = screen.getByRole('button', { name: /^édition$/i });
    const admin = screen.getByRole('button', { name: /^admin$/i });

    expect(lecteur).toBeInTheDocument();
    expect(redacteur).toBeInTheDocument();
    expect(editeur).toBeInTheDocument();
    expect(admin).toBeInTheDocument();

    // Keyboard: focus admin button and press Enter — should reveal "Panneau admin"
    lecteur.focus();
    await user.keyboard('{Tab}'); // to rédacteur
    await user.keyboard('{Tab}'); // to éditeur
    await user.keyboard('{Tab}'); // to admin
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('menuitem', { name: /panneau admin/i })).toBeInTheDocument();
  });
});

describe('Header — primary nav', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders a nav landmark', () => {
    renderHeader({ account: null });
    expect(screen.getByRole('navigation', { name: /navigation principale/i })).toBeInTheDocument();
  });

  it('renders the redesign nav links with correct hrefs ("Trouver" is a dropdown)', () => {
    renderHeader({ account: null });
    const expected = [
      { label: /découvrir/i,  href: '/decouvrir'  },
      { label: /galerie/i,    href: '/galerie'     },
      { label: /actualités/i, href: '/actualites'  },
      { label: /calendrier/i, href: '/calendrier'  },
    ];
    for (const { label, href } of expected) {
      expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', href);
    }
    // §11: "Trouver" is a menu button, not a link
    expect(screen.getByRole('button', { name: 'Trouver' })).toHaveAttribute('aria-haspopup', 'menu');
    // The redesign drops « Accueil » and « Lire »: the logo is the way home.
    expect(screen.queryByRole('link', { name: /^lire$/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /accueil/i })).toHaveAttribute('href', '/');
    // Studio and Ma liste are auth-gated — must not appear when logged out
    expect(screen.queryByRole('link', { name: /^studio$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^ma liste$/i })).not.toBeInTheDocument();
  });

  it('§11: the "Trouver" nav dropdown opens two destinations', async () => {
    const user = userEvent.setup();
    renderHeader({ account: null });
    const trigger = screen.getByRole('button', { name: 'Trouver' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: 'Trouver' });
    expect(within(menu).getByRole('menuitem', { name: 'Trouver des partenaires' })).toHaveAttribute('href', '/trouver');
    expect(within(menu).getByRole('menuitem', { name: 'Appels à projets' })).toHaveAttribute('href', '/appels');
  });

  it('§11: the "Trouver" dropdown is marked active on /trouver and on /appels', () => {
    vi.mocked(usePathname).mockReturnValue('/appels');
    renderHeader({ account: null });
    // aria-current="page" drives the .ep-nav-link accent (red) fill via CSS
    expect(screen.getByRole('button', { name: 'Trouver' })).toHaveAttribute('aria-current', 'page');
  });

  it('marks the active route with aria-current="page" and others without it', () => {
    vi.mocked(usePathname).mockReturnValue('/decouvrir');
    renderHeader({ account: null });
    expect(screen.getByRole('link', { name: /découvrir/i })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /galerie/i })).not.toHaveAttribute('aria-current');
  });
});

describe('Header — auth-gated nav items (Studio + Ma liste)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows Studio link when logged in', () => {
    renderHeader({ account: mockAccount });
    const link = screen.getByRole('link', { name: /^studio$/i });
    expect(link).toHaveAttribute('href', '/projets');
  });

  it('does not show Studio link when logged out', () => {
    renderHeader({ account: null });
    expect(screen.queryByRole('link', { name: /^studio$/i })).not.toBeInTheDocument();
  });

  it('shows Ma liste button when logged in', () => {
    renderHeader({ account: mockAccount });
    const link = screen.getByRole('link', { name: /ma liste/i });
    expect(link).toHaveAttribute('href', '/ma-liste');
  });

  it('does not show Ma liste button when logged out', () => {
    renderHeader({ account: null });
    expect(screen.queryByRole('link', { name: /ma liste/i })).not.toBeInTheDocument();
  });

  // P23/P24 — auth pages get the minimal bar; onboarding draws its own; « Créer » sits under the Studio bar.
  it('shows the minimal auth bar on /connexion and /mot-de-passe-oublie, nothing on /onboarding or /creer', () => {
    vi.mocked(usePathname).mockReturnValue('/connexion');
    const a = renderHeader({ account: null });
    expect(screen.getByRole('link', { name: "S'inscrire" })).toHaveAttribute('href', '/inscription');
    expect(screen.queryByRole('navigation', { name: /navigation principale/i })).toBeNull();
    a.unmount();
    vi.mocked(usePathname).mockReturnValue('/mot-de-passe-oublie');
    const b = renderHeader({ account: null });
    expect(screen.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/connexion');
    b.unmount();
    for (const path of ['/onboarding', '/creer']) {
      vi.mocked(usePathname).mockReturnValue(path);
      const { container, unmount } = renderHeader({ account: mockAccount });
      expect(container.querySelector('header, [class*="auth"]')).toBeNull();
      unmount();
    }
  });

  // The Studio (/projets, /projet/*) draws its own dark bar — the site header steps aside there.
  it('renders nothing inside the Studio (/projets, /projet/*)', () => {
    vi.mocked(usePathname).mockReturnValue('/projets');
    const { container } = renderHeader({ account: mockAccount });
    expect(container.querySelector('header')).toBeNull();
    vi.mocked(usePathname).mockReturnValue('/projet/lame-de-fond');
    const second = renderHeader({ account: mockAccount });
    expect(second.container.querySelector('header')).toBeNull();
  });

  it('Ma liste link has aria-current="page" on /ma-liste', () => {
    vi.mocked(usePathname).mockReturnValue('/ma-liste');
    renderHeader({ account: mockAccount });
    expect(screen.getByRole('link', { name: /ma liste/i })).toHaveAttribute('aria-current', 'page');
  });
});

describe('Header — hover/design class hooks', () => {
  beforeEach(() => vi.clearAllMocks());

  it('header element has ep-header class (constant height hook)', () => {
    renderHeader({ account: null });
    expect(screen.getByRole('banner')).toHaveClass('ep-header');
  });

  it('nav links have ep-nav-link class (accent hover hook)', () => {
    renderHeader({ account: null });
    expect(screen.getByRole('link', { name: /galerie/i })).toHaveClass('ep-nav-link');
    expect(screen.getByRole('link', { name: /découvrir/i })).toHaveClass('ep-nav-link');
  });

  it('logout button has ep-menu-item class (hover hook)', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));
    const logoutBtn = await screen.findByRole('menuitem', { name: /déconnexion/i });
    expect(logoutBtn).toHaveClass('ep-menu-item');
  });

  it('auth-gated bar entries carry the redesign bar classes', () => {
    renderHeader({ account: mockAccount });
    expect(screen.getByRole('link', { name: /ma liste/i })).toHaveClass('ep-bar-link');
    expect(screen.getByRole('link', { name: /^studio$/i })).toHaveClass('ep-bar-btn');
  });
});

describe('Header — search', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders search control when logged out', () => {
    renderHeader({ account: null });
    expect(screen.getByRole('button', { name: /rechercher/i })).toBeInTheDocument();
  });

  it('renders search control when logged in', () => {
    renderHeader({ account: mockAccount });
    expect(screen.getByRole('button', { name: /rechercher/i })).toBeInTheDocument();
  });
});

describe('Header — dropdown entries', () => {
  beforeEach(() => vi.clearAllMocks());

  async function openMenu(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));
  }

  it('shows Mon profil link to user slug', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    const item = await screen.findByRole('menuitem', { name: /mon profil/i });
    expect(item).toHaveAttribute('href', '/yuki-moreau');
  });

  it('MR-3 / MR-5: shows the Revenus link (its « Aperçu » tab)', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    const item = await screen.findByRole('menuitem', { name: 'Revenus' });
    expect(item).toHaveAttribute('href', '/revenus');
  });

  it('MR-4: shows the « Mes abonnements » link (the supporter manages their subscriptions)', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    const item = await screen.findByRole('menuitem', { name: 'Mes abonnements' });
    expect(item).toHaveAttribute('href', '/mes-abonnements');
  });

  it('MR-7: shows the « Mes paiements » link (receipts and refund requests)', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    const item = await screen.findByRole('menuitem', { name: 'Mes paiements' });
    expect(item).toHaveAttribute('href', '/mes-paiements');
  });

  it('shows Ma liste & coups de cœur link', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    const item = await screen.findByRole('menuitem', { name: /ma liste & coups de cœur/i });
    expect(item).toHaveAttribute('href', '/ma-liste');
  });

  it('shows Notifications link', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    const item = await screen.findByRole('menuitem', { name: /notifications/i });
    expect(item).toHaveAttribute('href', '/notifications');
  });

  it('shows Invitations link to /invitations (MC-3)', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    const item = await screen.findByRole('menuitem', { name: /^invitations$/i });
    expect(item).toHaveAttribute('href', '/invitations');
    expect(item).toHaveClass('ep-menu-item');
  });

  it('shows Mes candidatures link', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    const item = await screen.findByRole('menuitem', { name: /mes candidatures/i });
    expect(item).toHaveAttribute('href', '/mes-candidatures');
  });

  it('shows Mes appels à projets link', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    const item = await screen.findByRole('menuitem', { name: /mes appels à projets/i });
    expect(item).toHaveAttribute('href', '/candidatures-recues');
  });

  it('shows Contacts link (MC-8)', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    const item = await screen.findByRole('menuitem', { name: /^contacts$/i });
    expect(item).toHaveAttribute('href', '/contacts');
  });

  it('closes menu when a dropdown item is clicked', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: /mon profil/i }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

describe('Header — unread badge', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows no badge text when count is 0', () => {
    renderHeader({ account: mockAccount }, 0);
    expect(screen.queryByRole('button', { name: /notifications non lues/i })).not.toBeInTheDocument();
  });

  it('includes unread count in avatar button label when count > 0', () => {
    renderHeader({ account: mockAccount }, 5);
    expect(screen.getByRole('button', { name: /5 notifications non lues/i })).toBeInTheDocument();
  });

  it('shows count badge on Notifications dropdown item when count > 0', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount }, 5);
    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));
    const notifItem = await screen.findByRole('menuitem', { name: /notifications/i });
    expect(within(notifItem).getByText('5')).toBeInTheDocument();
  });
});

// PosterButton removed from nav per user request — no poster button on any page

describe('Header — keyboard a11y', () => {
  beforeEach(() => vi.clearAllMocks());

  it('closes menu on Escape and returns focus to avatar button', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    const avatarBtn = screen.getByRole('button', { name: /menu de yuki moreau/i });
    await user.click(avatarBtn);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(avatarBtn).toHaveFocus();
  });

  it('moves focus with ArrowDown among menuitems', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));
    await user.keyboard('{ArrowDown}');
    const menuitems = screen.getAllByRole('menuitem');
    expect(menuitems[0]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(menuitems[1]).toHaveFocus();
  });

  it('moves focus with ArrowUp among menuitems', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{ArrowDown}');
    const menuitems = screen.getAllByRole('menuitem');
    expect(menuitems[1]).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(menuitems[0]).toHaveFocus();
  });
});

// ─── F-5: Area badges (Messages, Demandes, Signalements) ────────────────────

const mockCounts: UnreadCounts = {
  total: 7,
  messages: 3,
  demandes: 2,
  signalements: 4,
};

function renderHeaderWithCounts(
  account: AccountSummary | null,
  counts: Partial<UnreadCounts> = {}
) {
  const fullCounts: UnreadCounts = { total: 0, messages: 0, demandes: 0, signalements: 0, ...counts };
  return render(
    <UnreadCountsContext.Provider value={{ counts: fullCounts, refresh: vi.fn() }}>
      <UnreadContext.Provider value={fullCounts.total}>
        <SessionContext.Provider
          value={{
            account,
            loading: false,
            refresh: vi.fn(),
            logout: vi.fn().mockResolvedValue(undefined),
          }}
        >
          <RoleSimulationProvider>
            <Header />
          </RoleSimulationProvider>
        </SessionContext.Provider>
      </UnreadContext.Provider>
    </UnreadCountsContext.Provider>
  );
}

describe('Header — F-5 area badges', () => {
  beforeEach(() => vi.clearAllMocks());

  // Messages link removed from primary nav per prototype TOP NAV replica.
  // Messages count is surfaced via the avatar total-unread badge (counts.total).
  it('messages count contributes to avatar unread badge', () => {
    renderHeaderWithCounts(mockAccount, { messages: 3, total: 3 });
    // Total unread shows on avatar aria-label
    expect(screen.getByRole('button', { name: /3 notifications non lues/i })).toBeInTheDocument();
  });

  it('shows Demandes badge on Mes appels à projets dropdown entry', async () => {
    const user = userEvent.setup();
    renderHeaderWithCounts(mockAccount, { demandes: 2 });
    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));
    expect(await screen.findByRole('img', { name: /2 demandes en attente/i })).toBeInTheDocument();
  });

  it('Demandes badge not shown when demandes count is 0', async () => {
    const user = userEvent.setup();
    renderHeaderWithCounts(mockAccount, { demandes: 0 });
    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));
    expect(screen.queryByRole('img', { name: /demandes en attente/i })).not.toBeInTheDocument();
  });

  it('shows Signalements badge for admin role', async () => {
    const user = userEvent.setup();
    renderHeaderWithCounts({ ...mockAccount, role: 'admin' }, { signalements: 4 });
    await user.click(screen.getByRole('button', { name: /menu de/i }));
    expect(await screen.findByRole('img', { name: /4 signalements/i })).toBeInTheDocument();
  });

  it('Signalements badge hidden for utilisateur even if count > 0', () => {
    renderHeaderWithCounts(mockAccount, { signalements: 4 });
    expect(screen.queryByRole('img', { name: /signalements/i })).not.toBeInTheDocument();
  });

  it('Signalements badge not shown for maintainer (no "Panneau admin" link host)', async () => {
    // Maintainer has "Espace modération" link, not "Panneau admin".
    // The signalements badge lives on the admin link, so no badge surface exists for maintainer.
    // The backend already gates signalements=0 for non-admin/maintainer; the nav badge
    // upgrade path is to add a dedicated signalements entry when the admin surface expands.
    const user = userEvent.setup();
    renderHeaderWithCounts({ ...mockAccount, role: 'maintainer' }, { signalements: 2 });
    await user.click(screen.getByRole('button', { name: /menu de/i }));
    await screen.findByRole('menuitem', { name: /espace modération/i });
    expect(screen.queryByRole('img', { name: /signalements/i })).not.toBeInTheDocument();
  });
});

// ─── F-14: Paramètres menu item ──────────────────────────────────────────────

describe('Header — F-14 Paramètres entry', () => {
  beforeEach(() => vi.clearAllMocks());

  async function openMenu(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: /menu de yuki moreau/i }));
  }

  it('shows "Paramètres" menuitem in dropdown when logged in', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    const item = await screen.findByRole('menuitem', { name: /paramètres/i });
    expect(item).toBeInTheDocument();
    expect(item).toHaveAttribute('href', '/parametres');
  });

  it('closes menu when Paramètres is clicked', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await openMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: /paramètres/i }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

// ─── F-7: Search overlay ─────────────────────────────────────────────────────

// Mock SearchOverlay so Header tests don't need to stub useSearch / fetchSearch
vi.mock('../components/SearchOverlay', () => ({
  default: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? (
      <div role="dialog" aria-label="Rechercher" aria-modal="true">
        <input aria-label="Rechercher" role="combobox" readOnly />
        <button onClick={onClose} aria-label="Fermer la recherche">Échap</button>
      </div>
    ) : null,
}));

describe('Header — F-7 search overlay', () => {
  beforeEach(() => vi.clearAllMocks());

  it('clicking the search button opens the overlay', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });
    await user.click(screen.getByRole('button', { name: /rechercher/i }));
    expect(screen.getByRole('dialog', { name: /rechercher/i })).toBeInTheDocument();
  });

  it('search button has aria-expanded=false when overlay is closed', () => {
    renderHeader({ account: mockAccount });
    const btn = screen.getByRole('button', { name: /rechercher/i });
    expect(btn).toHaveAttribute('aria-expanded', 'false');
  });

  it('search button shows when logged out', () => {
    renderHeader({ account: null });
    expect(screen.getByRole('button', { name: /rechercher/i })).toBeInTheDocument();
  });
});

describe('Header — responsive mobile nav', () => {
  beforeEach(() => vi.clearAllMocks());

  // §11: the hamburger degrades the "Trouver" dropdown to two plain entries.
  const NAV = [
    'Découvrir',
    'Galerie',
    'Actualités',
    'Trouver des partenaires',
    'Appels à projets',
    'Calendrier',
  ];

  it('hamburger toggle opens a mobile nav with the redesign links and closes on selection', async () => {
    const user = userEvent.setup();
    renderHeader({ account: mockAccount });

    const burger = screen.getByRole('button', { name: /ouvrir la navigation/i });
    expect(burger).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByRole('navigation', { name: /navigation principale \(mobile\)/i })
    ).toBeNull();

    await user.click(burger);
    const mobileNav = screen.getByRole('navigation', {
      name: /navigation principale \(mobile\)/i,
    });
    for (const label of NAV) {
      expect(within(mobileNav).getByRole('link', { name: label })).toBeInTheDocument();
    }

    await user.click(within(mobileNav).getByRole('link', { name: 'Découvrir' }));
    expect(
      screen.queryByRole('navigation', { name: /navigation principale \(mobile\)/i })
    ).toBeNull();
  });
});
