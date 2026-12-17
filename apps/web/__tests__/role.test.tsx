import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionContext } from '../lib/session';
import type { AccountSummary, UserRole } from '@encre-et-plume/shared';
import { RoleSimulationProvider, useEffectiveRole, useStaffView, canReach, demoRolesEnabled, ROLE_LABELS } from '../lib/role';

const base: AccountSummary = {
  id: 'a1',
  displayName: 'Yuki Moreau',
  email: 'yuki@example.com',
  role: 'utilisateur',
  verified: false,
  emailVerified: false,
  slug: 'yuki-moreau',
  avatar: null,
  createdAt: new Date().toISOString(),
  preferences: { theme: 'system', dmPolicy: 'requests' },
  needsCguReconsent: false,
  onboarded: false,
  isAdult: true,
};

// Minimal consumer to expose context values in tests
function RoleConsumer() {
  const { effectiveRole, setSimulatedRole } = useEffectiveRole();
  return (
    <div>
      <span data-testid="role">{effectiveRole}</span>
      <button onClick={() => setSimulatedRole('admin')}>set admin</button>
      <button onClick={() => setSimulatedRole('editor')}>set editor</button>
      <button onClick={() => setSimulatedRole(null)}>reset</button>
    </div>
  );
}

function wrap(account: AccountSummary | null) {
  return render(
    <SessionContext.Provider
      value={{ account, loading: false, refresh: vi.fn(), logout: vi.fn() }}
    >
      <RoleSimulationProvider>
        <RoleConsumer />
      </RoleSimulationProvider>
    </SessionContext.Provider>
  );
}

describe('useEffectiveRole', () => {
  it('defaults to utilisateur when account is null', () => {
    wrap(null);
    expect(screen.getByTestId('role')).toHaveTextContent('utilisateur');
  });

  it('returns account.role when no simulation is active', () => {
    wrap({ ...base, role: 'maintainer' });
    expect(screen.getByTestId('role')).toHaveTextContent('maintainer');
  });

  it('overrides account.role when a simulated role is set', async () => {
    const user = userEvent.setup();
    wrap({ ...base, role: 'utilisateur' });
    await user.click(screen.getByText('set admin'));
    expect(screen.getByTestId('role')).toHaveTextContent('admin');
  });

  it('falls back to account.role when simulation is reset to null', async () => {
    const user = userEvent.setup();
    wrap({ ...base, role: 'maintainer' });
    await user.click(screen.getByText('set admin'));
    expect(screen.getByTestId('role')).toHaveTextContent('admin');
    await user.click(screen.getByText('reset'));
    expect(screen.getByTestId('role')).toHaveTextContent('maintainer');
  });

  it('setSimulatedRole can switch between different roles', async () => {
    const user = userEvent.setup();
    wrap(base);
    await user.click(screen.getByText('set admin'));
    expect(screen.getByTestId('role')).toHaveTextContent('admin');
    await user.click(screen.getByText('set editor'));
    expect(screen.getByTestId('role')).toHaveTextContent('editor');
  });
});

// F-2 security: the client-side demo switcher must not exist in deployed builds.
describe('demo role switcher availability', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is on outside production builds (dev, tests) by default', () => {
    expect(demoRolesEnabled()).toBe(true);
  });

  it('is off when NEXT_PUBLIC_DEMO_ROLES=0', () => {
    vi.stubEnv('NEXT_PUBLIC_DEMO_ROLES', '0');
    expect(demoRolesEnabled()).toBe(false);
  });

  it('is off in a production build unless NEXT_PUBLIC_DEMO_ROLES=1', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(demoRolesEnabled()).toBe(false);
    vi.stubEnv('NEXT_PUBLIC_DEMO_ROLES', '1');
    expect(demoRolesEnabled()).toBe(true);
  });

  it('ignores a simulated role when the switcher is off', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEMO_ROLES', '0');
    const user = userEvent.setup();
    wrap({ ...base, role: 'utilisateur' });
    await user.click(screen.getByText('set admin'));
    expect(screen.getByTestId('role')).toHaveTextContent('utilisateur');
  });
});

describe('canReach', () => {
  const editor = { ...base, role: 'editor' as UserRole, verified: true };

  it('is false when signed out', () => {
    expect(canReach('admin', 'admin', null)).toBe(false);
  });

  it('needs the exact role', () => {
    expect(canReach('admin', 'admin', { ...base, role: 'admin' })).toBe(true);
    expect(canReach('maintainer', 'maintainer', { ...base, role: 'maintainer' })).toBe(true);
    expect(canReach('admin', 'maintainer', { ...base, role: 'maintainer' })).toBe(false);
    expect(canReach('editor', 'utilisateur', base)).toBe(false);
    expect(canReach(['admin', 'maintainer'], 'maintainer', { ...base, role: 'maintainer' })).toBe(true);
    expect(canReach(['admin', 'maintainer'], 'editor', { ...base, role: 'editor', verified: true })).toBe(false);
  });

  it('a real editor also needs the admin-set verified flag', () => {
    expect(canReach('editor', 'editor', editor)).toBe(true);
    expect(canReach('editor', 'editor', { ...editor, verified: false })).toBe(false);
  });

  it('a simulated editor (demo builds only) skips the verified flag', () => {
    expect(canReach('editor', 'editor', base)).toBe(true);
  });

  it('Task 22: an admin holds every staff power, so reaches every staff space', () => {
    const admin = { ...base, role: 'admin' as UserRole };
    expect(canReach('editor', 'admin', admin)).toBe(true);
    expect(canReach('maintainer', 'admin', admin)).toBe(true);
    expect(canReach(['admin', 'maintainer'], 'admin', admin)).toBe(true);
  });

  it('Task 22: a real admin simulating another role (demo) is gated as that role', () => {
    const admin = { ...base, role: 'admin' as UserRole };
    expect(canReach('editor', 'maintainer', admin)).toBe(false);
    expect(canReach('maintainer', 'utilisateur', admin)).toBe(false);
  });
});

describe('ROLE_LABELS', () => {
  it('Task 22: the editorial role is shown as « Modération » (the stored key stays maintainer)', () => {
    expect(ROLE_LABELS.maintainer).toBe('Modération');
  });
});

// Task 24: staff controls on public pages follow the viewed role, and a simulation only ever hides one.
describe('useStaffView', () => {
  function StaffConsumer({ account }: { account: AccountSummary | null }) {
    const can = useStaffView(account);
    const { setSimulatedRole } = useEffectiveRole();
    return (
      <div>
        <span data-testid="moderation">{String(can('maintainer'))}</span>
        <span data-testid="editor">{String(can('editor'))}</span>
        <span data-testid="admin">{String(can('admin'))}</span>
        {(['editor', 'maintainer', 'utilisateur', 'admin'] as UserRole[]).map((r) => (
          <button key={r} onClick={() => setSimulatedRole(r)}>
            view {r}
          </button>
        ))}
      </div>
    );
  }
  const view = (account: AccountSummary | null) =>
    render(
      <SessionContext.Provider value={{ account, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <RoleSimulationProvider>
          <StaffConsumer account={account} />
        </RoleSimulationProvider>
      </SessionContext.Provider>,
    );
  const flags = () => ['moderation', 'editor', 'admin'].map((k) => screen.getByTestId(k).textContent);

  it('follows the account role with no simulation (an admin holds every staff power)', () => {
    view({ ...base, role: 'admin' });
    expect(flags()).toEqual(['true', 'true', 'true']);
  });

  it('an admin viewing as « Édition » keeps the publisher tools and loses the moderation and admin ones', async () => {
    view({ ...base, role: 'admin' });
    await userEvent.setup().click(screen.getByText('view editor'));
    expect(flags()).toEqual(['false', 'true', 'false']);
  });

  it('an admin viewing as « Membre » sees no staff control', async () => {
    view({ ...base, role: 'admin' });
    await userEvent.setup().click(screen.getByText('view utilisateur'));
    expect(flags()).toEqual(['false', 'false', 'false']);
  });

  it('a real publisher never sees moderation controls, even simulating a staff role', async () => {
    view({ ...base, role: 'editor', verified: true });
    expect(flags()).toEqual(['false', 'true', 'false']);
    await userEvent.setup().click(screen.getByText('view maintainer'));
    expect(flags()).toEqual(['false', 'false', 'false']);
  });

  it('an unverified publisher and a member simulating « Édition » get no publisher tools', async () => {
    const { unmount } = view({ ...base, role: 'editor', verified: false });
    expect(screen.getByTestId('editor')).toHaveTextContent('false');
    unmount();
    view(base);
    await userEvent.setup().click(screen.getByText('view admin'));
    expect(flags()).toEqual(['false', 'false', 'false']);
  });

  it('outside the provider, the account role decides', () => {
    render(<StaffConsumer account={{ ...base, role: 'maintainer' }} />);
    expect(flags()).toEqual(['true', 'false', 'false']);
  });
});
