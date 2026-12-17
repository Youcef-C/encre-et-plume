// Task 25 « Voir en tant que »: the site-wide banner and « Quitter », the shared read-only lock, the hidden demo role
// switcher, and the server's 403 « Lecture seule » surfacing as a toast when a write control was missed.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, renderHook, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary } from '@encre-et-plume/shared';
import { SessionContext, SessionProvider } from '../lib/session';
import { RoleSimulationProvider, useEffectiveRole } from '../lib/role';
import { useReadOnly } from '../lib/viewAs';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('../lib/unread', () => ({
  useUnreadCount: () => 0,
  useUnreadCounts: () => ({ counts: { demandes: 0, signalements: 0 } }),
}));

import ViewAsBanner, { PrivateMessagesNotice } from '../components/ViewAsBanner';
import AccountMenu from '../components/AccountMenu';
import ToastHost from '../components/ToastHost';
import FollowButton from '../components/FollowButton';
import { getMe, stopViewAs } from '../lib/api';
import { useReaction } from '../lib/useReaction';

const member: AccountSummary = {
  id: 'u1',
  displayName: 'Mia Membre',
  email: 'mia@example.com',
  role: 'utilisateur',
  verified: false,
  slug: 'mia',
  avatar: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  preferences: { theme: 'system', dmPolicy: 'requests' },
  emailVerified: true,
  needsCguReconsent: false,
  onboarded: true,
  isAdult: true,
};
const viewed: AccountSummary = { ...member, viewAs: { by: 'Awa Admin', until: '2099-01-01T00:00:00.000Z' } };

const withSession = (account: AccountSummary | null, ui: React.ReactNode) =>
  render(<SessionContext.Provider value={{ account, loading: false, refresh: vi.fn(), logout: vi.fn() }}>{ui}</SessionContext.Provider>);

const realLocation = window.location;
const assign = vi.fn();
const reload = vi.fn();
beforeEach(() => {
  assign.mockReset();
  reload.mockReset();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, assign, reload } });
});
afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  vi.unstubAllGlobals();
});

const json = (status: number, body: unknown) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body });

describe('ViewAsBanner', () => {
  it('says who the admin browses as, read-only', () => {
    withSession(viewed, <ViewAsBanner />);
    expect(screen.getByRole('status')).toHaveTextContent('Vous naviguez en tant que Mia Membre, en lecture seule.');
  });

  it('renders nothing outside the mode', () => {
    const { container } = withSession(member, <ViewAsBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('« Quitter » ends the mode then returns to the person’s page in the back office', async () => {
    const fetch = vi.fn().mockResolvedValue(json(204, null));
    vi.stubGlobal('fetch', fetch);
    const user = userEvent.setup();
    withSession(viewed, <ViewAsBanner />);
    await user.click(screen.getByRole('button', { name: 'Quitter' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/admin/utilisateurs/u1'));
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/admin\/view-as\/stop$/), expect.objectContaining({ method: 'POST' }));
  });

  it('fix 4: a « Quitter » the API could not complete says so and keeps the banner (no reload)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(503, { statusCode: 503, message: 'Impossible de quitter pour le moment, réessayez.', error: 'Service Unavailable' })));
    const user = userEvent.setup();
    withSession(viewed, <><ViewAsBanner /><ToastHost /></>);
    await user.click(screen.getByRole('button', { name: 'Quitter' }));
    expect(await screen.findByText('Impossible de quitter pour le moment, réessayez.')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Quitter' })).toBeInTheDocument();
  });
});

describe('fix 1: PrivateMessagesNotice', () => {
  it('points to « Surveillance des messages »: the link leaves the mode first, then opens it', async () => {
    const fetch = vi.fn().mockResolvedValue(json(204, null));
    vi.stubGlobal('fetch', fetch);
    withSession(viewed, <PrivateMessagesNotice />);
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'Messages privés : utilisez la Surveillance des messages.')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Surveillance des messages' });
    expect(link).toHaveAttribute('href', '/admin/messages');
    await userEvent.click(link);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/admin/messages'));
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/admin\/view-as\/stop$/), expect.objectContaining({ method: 'POST' }));
  });
});

describe('fix 4: the web notices when the mode starts or ends elsewhere', () => {
  const me = (account: AccountSummary) => json(200, account);
  afterEach(() => vi.useRealTimers());

  it('at the end of the mode (/auth/me without viewAs) it reloads the real session', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const until = new Date(Date.now() + 500).toISOString();
    const fetch = vi.fn().mockResolvedValueOnce(me({ ...member, viewAs: { by: 'Awa Admin', until } })).mockResolvedValue(me({ ...member, id: 'admin-1', role: 'admin' }));
    vi.stubGlobal('fetch', fetch);
    render(<SessionProvider><ViewAsBanner /></SessionProvider>);
    expect(await screen.findByRole('button', { name: 'Quitter' })).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(reload).toHaveBeenCalled();
  });

  it('a 403 « Lecture seule » the page did not expect (the mode started in another tab) re-reads the session and reloads', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(me(member)) // the first /auth/me: not in the mode
      .mockResolvedValueOnce(json(403, { statusCode: 403, message: 'Lecture seule', error: 'VIEW_AS_READ_ONLY' }))
      .mockResolvedValue(me(viewed));
    vi.stubGlobal('fetch', fetch);
    render(<SessionProvider><span>page</span></SessionProvider>);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await act(async () => {
      await stopViewAs().catch(() => {}); // any write refused with « Lecture seule »
    });
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });
});

function Probe() {
  const { readOnly, lock } = useReadOnly();
  return (
    <>
      <span data-testid="ro">{String(readOnly)}</span>
      <button type="button" disabled={false} {...lock}>Publier</button>
    </>
  );
}

describe('useReadOnly', () => {
  it('locks write controls with the « Lecture seule » hint in the mode', () => {
    withSession(viewed, <Probe />);
    const btn = screen.getByRole('button', { name: 'Publier' });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('title', 'Lecture seule');
    expect(screen.getByTestId('ro')).toHaveTextContent('true');
  });

  it('a real control: « Suivre » is locked', () => {
    withSession(viewed, <FollowButton creatorId="c1" name="Kai" account={viewed} initial={{ isFollowing: false, followers: 3 }} />);
    expect(screen.getByRole('button', { name: 'Suivre Kai' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('« Ma liste » and ♥ stay still: no optimistic flip, no request, the « Lecture seule » toast', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <SessionContext.Provider value={{ account: viewed, loading: false, refresh: vi.fn(), logout: vi.fn() }}>{children}</SessionContext.Provider>
    );
    const { result } = renderHook(() => useReaction({ targetType: 'work', targetId: 'w', kind: 'save', account: viewed, initialActive: false, initialCount: 2 }), { wrapper });
    render(<ToastHost />);
    vi.useFakeTimers();
    act(() => result.current.toggle());
    expect(result.current.active).toBe(false);
    expect(result.current.count).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Lecture seule');
    act(() => vi.runAllTimers()); // the notice clears on its own
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('changes nothing outside it', () => {
    withSession(member, <Probe />);
    const btn = screen.getByRole('button', { name: 'Publier' });
    expect(btn).toBeEnabled();
    expect(btn).not.toHaveAttribute('title');
  });
});

describe('the demo role switcher', () => {
  const open = async (account: AccountSummary) => {
    const user = userEvent.setup();
    withSession(account, <RoleSimulationProvider><AccountMenu /></RoleSimulationProvider>);
    await user.click(screen.getByRole('button', { name: /menu|compte|Mia/i }));
  };

  it('is there outside the mode (demo builds)', async () => {
    await open(member);
    expect(screen.getByRole('group', { name: 'Changer de rôle (démo)' })).toBeInTheDocument();
  });

  it('is hidden while viewing as someone, and a simulation never applies', async () => {
    await open(viewed);
    expect(screen.queryByRole('group', { name: 'Changer de rôle (démo)' })).not.toBeInTheDocument();
  });

  it('the effective role is the viewed account’s own, whatever was simulated', async () => {
    function Sim() {
      const { effectiveRole, setSimulatedRole } = useEffectiveRole();
      return <button type="button" onClick={() => setSimulatedRole('admin')}>{effectiveRole}</button>;
    }
    const user = userEvent.setup();
    withSession(viewed, <RoleSimulationProvider><Sim /></RoleSimulationProvider>);
    await user.click(screen.getByRole('button'));
    expect(screen.getByRole('button')).toHaveTextContent('utilisateur');
  });
});

describe('a missed write control', () => {
  it('another 403 stays the caller’s business (no toast)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(403, { statusCode: 403, message: 'Interdit', error: 'FORBIDDEN' })));
    const { container } = render(<ToastHost />);
    await act(async () => {
      await stopViewAs().catch(() => {});
    });
    expect(container).toBeEmptyDOMElement();
  });

  it('fails safely: the server’s 403 « Lecture seule » shows as a toast', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(403, { statusCode: 403, message: 'Lecture seule', error: 'VIEW_AS_READ_ONLY' })));
    render(<ToastHost />);
    await act(async () => {
      await getMe().catch(() => {});
    });
    expect(screen.getByRole('status')).toHaveTextContent('Lecture seule');
  });
});
