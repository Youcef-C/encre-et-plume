import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary } from '@encre-et-plume/shared';
import FollowButton from '../components/FollowButton';

const { mockPush } = vi.hoisted(() => ({ mockPush: vi.fn() }));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: null, loading: false }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));
vi.mock('../lib/api', () => ({
  followCreator: vi.fn().mockResolvedValue(undefined),
  unfollowCreator: vi.fn().mockResolvedValue(undefined),
  getFollowers: vi.fn().mockResolvedValue({ count: 4, isFollowing: false, items: [], nextCursor: null }),
}));
import { followCreator, unfollowCreator, getFollowers } from '../lib/api';

const account = { id: 'viewer-1' } as AccountSummary;
const base = { creatorId: 'theo-1', name: 'Théo M.', account };

describe('FollowButton', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders nothing on your own profile', () => {
    const { container } = render(<FollowButton {...base} creatorId="viewer-1" initial={{ isFollowing: false, followers: 0 }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('sends a visitor to the sign-in page on click, without calling the API', async () => {
    render(<FollowButton {...base} account={null} initial={{ isFollowing: false, followers: 0 }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Suivre Théo M.' }));
    expect(mockPush).toHaveBeenCalledWith('/connexion?redirect=%2F');
    expect(followCreator).not.toHaveBeenCalled();
  });

  it('follows optimistically, exposes the pressed state and reports the new count', async () => {
    const onChange = vi.fn();
    render(<FollowButton {...base} initial={{ isFollowing: false, followers: 3 }} onChange={onChange} />);
    const btn = screen.getByRole('button', { name: 'Suivre Théo M.' });
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(btn);
    expect(followCreator).toHaveBeenCalledWith('theo-1');
    expect(onChange).toHaveBeenCalledWith(true, 4);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ne plus suivre Théo M.' })).toHaveAttribute('aria-pressed', 'true'));
  });

  it('unfollows from the followed state', async () => {
    const onChange = vi.fn();
    render(<FollowButton {...base} initial={{ isFollowing: true, followers: 4 }} onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ne plus suivre Théo M.' }));
    expect(unfollowCreator).toHaveBeenCalledWith('theo-1');
    expect(onChange).toHaveBeenCalledWith(false, 3);
  });

  it('reverts and toasts when the request fails', async () => {
    vi.mocked(followCreator).mockRejectedValueOnce({ statusCode: 500, message: 'Erreur' });
    const onChange = vi.fn();
    render(<FollowButton {...base} initial={{ isFollowing: false, followers: 3 }} onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: 'Suivre Théo M.' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Suivre Théo M.' })).toHaveAttribute('aria-pressed', 'false'));
    expect(onChange).toHaveBeenLastCalledWith(false, 3);
    expect(screen.getByRole('status')).toHaveTextContent('Impossible de modifier votre abonnement.');
  });

  it('keeps the same button element across the toggle so keyboard focus survives', async () => {
    render(<FollowButton {...base} initial={{ isFollowing: false, followers: 3 }} />);
    const btn = screen.getByRole('button', { name: 'Suivre Théo M.' });
    btn.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(btn).toHaveAttribute('aria-pressed', 'true'));
    expect(btn).toBe(screen.getByRole('button', { name: 'Ne plus suivre Théo M.' }));
    expect(btn).toHaveFocus();
  });

  it('ignores clicks while a request is pending and does not flash the unfollow face after following', async () => {
    let resolve!: () => void;
    vi.mocked(followCreator).mockReturnValueOnce(new Promise<void>((r) => (resolve = r)));
    render(<FollowButton {...base} initial={{ isFollowing: false, followers: 3 }} />);
    const btn = screen.getByRole('button', { name: 'Suivre Théo M.' });
    await userEvent.click(btn);
    const followed = screen.getByRole('button', { name: 'Ne plus suivre Théo M.' });
    expect(followed).toHaveAttribute('aria-disabled', 'true');
    expect(followed).not.toBeDisabled();
    expect(followed).toHaveTextContent('Suivi'); // pointer still on it, yet no unfollow face
    await userEvent.click(followed);
    expect(unfollowCreator).not.toHaveBeenCalled();
    resolve();
    await waitFor(() => expect(followed).not.toHaveAttribute('aria-disabled'));
  });

  it('keeps the optimistic state when a stale refetched initial lands after the click', async () => {
    const { rerender } = render(<FollowButton {...base} initial={{ isFollowing: false, followers: 3 }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Suivre Théo M.' }));
    rerender(<FollowButton {...base} initial={{ isFollowing: false, followers: 4 }} />);
    expect(screen.getByRole('button', { name: 'Ne plus suivre Théo M.' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('loads its own state when no initial value is given (work credits, illustration)', async () => {
    vi.mocked(getFollowers).mockResolvedValueOnce({ count: 4, isFollowing: true, items: [], nextCursor: null });
    render(<FollowButton {...base} />);
    expect(await screen.findByRole('button', { name: 'Ne plus suivre Théo M.' })).toBeInTheDocument();
    expect(getFollowers).toHaveBeenCalledWith('theo-1', { limit: 1 });
  });
});
