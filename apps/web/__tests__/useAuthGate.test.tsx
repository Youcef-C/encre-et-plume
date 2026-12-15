import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import { useAuthGate } from '../lib/useAuthGate';
import FollowButton from '../components/FollowButton';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('../lib/api', () => ({
  followCreator: vi.fn().mockResolvedValue(undefined),
  unfollowCreator: vi.fn().mockResolvedValue(undefined),
  getFollowers: vi.fn().mockResolvedValue({ count: 0, isFollowing: false, items: [], nextCursor: null }),
}));
import { followCreator } from '../lib/api';

const me = { id: 'me-1' } as AccountSummary;
const session = (account: AccountSummary | null, loading: boolean) => ({
  account,
  loading,
  refresh: async () => {},
  logout: async () => {},
});

function Probe({ account, act: run }: { account: AccountSummary | null; act: () => void }) {
  const gate = useAuthGate(account);
  return <button onClick={() => gate(run)}>go</button>;
}
const probe = (account: AccountSummary | null, loading: boolean, run: () => void) => (
  <SessionContext.Provider value={session(account, loading)}>
    <Probe account={account} act={run} />
  </SessionContext.Provider>
);

describe('useAuthGate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, '', '/oeuvre/lame-de-fond?x=1');
  });

  it('while the session loads, a click neither acts nor redirects', async () => {
    const run = vi.fn();
    render(probe(null, true, run));
    await userEvent.click(screen.getByText('go'));
    expect(push).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('a held click acts once the session resolves to a signed-in person', async () => {
    const run = vi.fn();
    const { rerender } = render(probe(null, true, run));
    await userEvent.click(screen.getByText('go'));
    rerender(probe(me, false, run));
    expect(run).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });

  it('a held click redirects once the session resolves to a visitor, keeping the current path', async () => {
    const run = vi.fn();
    const { rerender } = render(probe(null, true, run));
    await userEvent.click(screen.getByText('go'));
    rerender(probe(null, false, run));
    expect(run).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith('/connexion?redirect=%2Foeuvre%2Flame-de-fond%3Fx%3D1');
  });

  it('a visitor is redirected at once; a signed-in person acts at once', async () => {
    const run = vi.fn();
    const { rerender } = render(probe(null, false, run));
    await userEvent.click(screen.getByText('go'));
    expect(push).toHaveBeenCalledTimes(1);
    rerender(probe(me, false, run));
    await userEvent.click(screen.getByText('go'));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('FollowButton: an early click from a signed-in person follows instead of redirecting', async () => {
    const view = (account: AccountSummary | null, loading: boolean) => (
      <SessionContext.Provider value={session(account, loading)}>
        <FollowButton creatorId="theo-1" name="Théo M." account={account} initial={{ isFollowing: false, followers: 0 }} />
      </SessionContext.Provider>
    );
    const { rerender } = render(view(null, true));
    await userEvent.click(screen.getByRole('button', { name: 'Suivre Théo M.' }));
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Suivre Théo M.' })).toHaveAttribute('aria-busy', 'true');
    await act(async () => rerender(view(me, false)));
    expect(push).not.toHaveBeenCalled();
    expect(followCreator).toHaveBeenCalledWith('theo-1');
    expect(screen.getByRole('button', { name: /Théo M\./ })).not.toHaveAttribute('aria-busy');
  });
});
