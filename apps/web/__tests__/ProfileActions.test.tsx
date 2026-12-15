import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, ProfileResponse } from '@encre-et-plume/shared';
import ProfileActions from '../components/ProfileActions';

const { mockPush } = vi.hoisted(() => ({ mockPush: vi.fn() }));
const sess = vi.hoisted(() => ({ loading: false }));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: null, loading: sess.loading }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));

// The invite modal fetches projects on open — stub the API so it renders cleanly.
vi.mock('../lib/api', () => ({
  getMyProjects: vi.fn().mockResolvedValue({ items: [] }),
  createInvitation: vi.fn(),
  createBlock: vi.fn().mockResolvedValue({ id: 'b1', userId: 'theo-1', kind: 'block', createdAt: '2026-07-08T00:00:00.000Z' }),
  deleteBlock: vi.fn().mockResolvedValue(undefined),
  sendConnectionRequest: vi.fn().mockResolvedValue({ id: 'c1', status: 'pending' }),
  withdrawConnectionRequest: vi.fn().mockResolvedValue(undefined),
  removeContact: vi.fn().mockResolvedValue(undefined),
  followCreator: vi.fn().mockResolvedValue(undefined),
  unfollowCreator: vi.fn().mockResolvedValue(undefined),
}));

import { createBlock, deleteBlock, sendConnectionRequest, withdrawConnectionRequest, removeContact } from '../lib/api';

const profile = {
  userId: 'theo-1',
  slug: 'theo-m',
  displayName: 'Théo M.',
  avatar: null,
  roleLine: 'Dessin, Lyon',
  creatorRoles: ['dessinateur'],
  viewerHasBlocked: false,
  blockedByTarget: false,
  connectionState: 'none',
  viewerIsFollowing: false,
  counters: { followers: 12, likes: 0, works: 0, supporters: 0 },
} as unknown as ProfileResponse;

const account: AccountSummary = {
  id: 'viewer-1',
  displayName: 'Camille R.',
  email: 'camille@example.com',
  role: 'utilisateur',
  verified: false,
  emailVerified: true,
  slug: 'camille-roux',
  avatar: null,
  createdAt: new Date().toISOString(),
  preferences: { theme: 'system', dmPolicy: 'requests' },
  needsCguReconsent: false,
  onboarded: true,
  isAdult: true,
};

describe('ProfileActions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('Suivre follows, reports the new count to the page, and no button shows on your own profile', async () => {
    const onFollowChange = vi.fn();
    const { unmount } = render(<ProfileActions profile={profile} account={account} onFollowChange={onFollowChange} />);
    await userEvent.click(screen.getByRole('button', { name: 'Suivre Théo M.' }));
    expect(onFollowChange).toHaveBeenCalledWith(true, 13);
    unmount();
    render(<ProfileActions profile={profile} account={{ ...account, id: 'theo-1' }} />);
    expect(screen.queryByRole('button', { name: /suivre/i })).not.toBeInTheDocument();
  });

  it('renders the P8 visitor action row (Suivre · Se connecter · Message) + the collab CTA of a non-seeking profile', () => {
    render(<ProfileActions profile={profile} account={account} />);
    expect(screen.getByRole('button', { name: /^suivre théo m\.$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /se connecter/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^message$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /proposer une collab/i })).toBeInTheDocument();
    // The Soutenir stub is not part of the redesign's row.
    expect(screen.queryByRole('button', { name: /soutenir/i })).not.toBeInTheDocument();
  });

  it('a seeking profile carries the collab CTA in its aside card, not in the row', () => {
    const seeking = { ...profile, seeking: { active: true } } as unknown as ProfileResponse;
    render(<ProfileActions profile={seeking} account={account} />);
    expect(screen.queryByRole('button', { name: /proposer une collab/i })).not.toBeInTheDocument();
  });

  it('Message sends an anonymous visitor to /connexion', async () => {
    const user = userEvent.setup();
    render(<ProfileActions profile={profile} account={null} />);
    await user.click(screen.getByRole('button', { name: /^message$/i }));
    expect(mockPush).toHaveBeenCalledWith('/connexion?redirect=%2F');
  });

  it('the ⋯ menu lists the P8 items; « Voir les collections » switches the tab', async () => {
    const user = userEvent.setup();
    const onShowTab = vi.fn();
    render(<ProfileActions profile={profile} account={account} onShowTab={onShowTab} />);
    await user.click(screen.getByRole('button', { name: /plus d'actions sur le profil de théo m\./i }));
    const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
    expect(items).toEqual([
      'Soutenir Théo M.',
      'Partager le profil',
      'Copier le lien',
      'Voir les œuvres',
      'Voir les collections',
      'Masquer ce profil',
      'Bloquer Théo M.',
      'Signaler',
    ]);
    await user.click(screen.getByRole('menuitem', { name: 'Voir les collections' }));
    expect(onShowTab).toHaveBeenCalledWith('Collections');
  });

  it('MR-1: « Soutenir » opens the creator\'s support page, for visitors too (sign-in comes before payment)', async () => {
    const user = userEvent.setup();
    render(<ProfileActions profile={profile} account={null} />);
    await user.click(screen.getByRole('button', { name: /plus d'actions/i }));
    await user.click(await screen.findByRole('menuitem', { name: 'Soutenir Théo M.' }));
    expect(mockPush).toHaveBeenCalledWith('/soutenir/profil/theo-m');
  });

  it('« Masquer ce profil » mutes the account', async () => {
    const user = userEvent.setup();
    render(<ProfileActions profile={profile} account={account} />);
    await user.click(screen.getByRole('button', { name: /plus d'actions sur le profil de théo m\./i }));
    await user.click(await screen.findByRole('menuitem', { name: 'Masquer ce profil' }));
    expect(createBlock).toHaveBeenCalledWith({ userId: 'theo-1', kind: 'mute' });
    expect(await screen.findByText('Profil masqué.')).toBeInTheDocument();
  });

  it('opens the invite modal for a signed-in visitor', async () => {
    const user = userEvent.setup();
    render(<ProfileActions profile={profile} account={account} />);
    await user.click(screen.getByRole('button', { name: /proposer une collab/i }));
    expect(await screen.findByRole('dialog', { name: /inviter théo m\./i })).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('a click before the session resolves neither redirects nor opens anything', async () => {
    sess.loading = true;
    render(<ProfileActions profile={profile} account={null} />);
    await userEvent.click(screen.getByRole('button', { name: /proposer une collab/i }));
    await userEvent.click(screen.getByRole('button', { name: /^message$/i }));
    sess.loading = false;
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('redirects an anonymous visitor to /connexion instead of opening the modal', async () => {
    const user = userEvent.setup();
    render(<ProfileActions profile={profile} account={null} />);
    await user.click(screen.getByRole('button', { name: /proposer une collab/i }));
    expect(mockPush).toHaveBeenCalledWith('/connexion?redirect=%2F');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('gives anonymous visitors only the share/view items — no mute, block or report', async () => {
    const user = userEvent.setup();
    render(<ProfileActions profile={profile} account={null} />);
    await user.click(screen.getByRole('button', { name: /plus d'actions/i }));
    expect(await screen.findByRole('menuitem', { name: 'Copier le lien' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /^bloquer/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /masquer/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /signaler/i })).not.toBeInTheDocument();
  });

  it('hides the overflow menu on your own profile', () => {
    render(<ProfileActions profile={{ ...profile, userId: account.id } as unknown as ProfileResponse} account={account} />);
    expect(screen.queryByRole('button', { name: /plus d'actions/i })).not.toBeInTheDocument();
  });

  it('opens the block confirmation modal from the overflow menu', async () => {
    const user = userEvent.setup();
    render(<ProfileActions profile={profile} account={account} />);
    await user.click(screen.getByRole('button', { name: /plus d'actions sur le profil de théo m\./i }));
    await user.click(await screen.findByRole('menuitem', { name: /^bloquer théo m\.$/i }));
    expect(await screen.findByRole('dialog', { name: /bloquer théo m\./i })).toBeInTheDocument();
  });

  // ── MC-10 round 2 (F9): blocker-side profile state ─────────────────────────
  const blockedProfile = { ...profile, viewerHasBlocked: true } as unknown as ProfileResponse;

  it('offers a "Débloquer" item (not "Bloquer") when the viewer has blocked this profile', async () => {
    const user = userEvent.setup();
    render(<ProfileActions profile={blockedProfile} account={account} />);
    await user.click(screen.getByRole('button', { name: /plus d'actions sur le profil de théo m\./i }));
    expect(await screen.findByRole('menuitem', { name: /débloquer théo m\./i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /^bloquer/i })).not.toBeInTheDocument();
  });

  it('"Débloquer" calls deleteBlock, reports the change, and flips the menu back to "Bloquer"', async () => {
    const user = userEvent.setup();
    const onBlockedChange = vi.fn();
    render(
      <ProfileActions profile={blockedProfile} account={account} onBlockedChange={onBlockedChange} />,
    );
    await user.click(screen.getByRole('button', { name: /plus d'actions sur le profil de théo m\./i }));
    await user.click(await screen.findByRole('menuitem', { name: /débloquer théo m\./i }));
    expect(deleteBlock).toHaveBeenCalledWith('theo-1', 'block');
    expect(await screen.findByText('Compte débloqué.')).toBeInTheDocument();
    expect(onBlockedChange).toHaveBeenCalledWith(false);
    // The overflow now offers "Bloquer" again (uncontrolled internal state flipped).
    await user.click(screen.getByRole('button', { name: /plus d'actions sur le profil de théo m\./i }));
    expect(await screen.findByRole('menuitem', { name: /^bloquer théo m\.$/i })).toBeInTheDocument();
  });

  it('reports the blocked state after a successful block from the modal (no refetch)', async () => {
    const user = userEvent.setup();
    const onBlockedChange = vi.fn();
    render(<ProfileActions profile={profile} account={account} onBlockedChange={onBlockedChange} />);
    await user.click(screen.getByRole('button', { name: /plus d'actions sur le profil de théo m\./i }));
    await user.click(await screen.findByRole('menuitem', { name: /^bloquer théo m\.$/i }));
    const dialog = await screen.findByRole('dialog', { name: /bloquer théo m\./i });
    const { getByRole } = within(dialog);
    await user.click(getByRole('button', { name: 'Bloquer' }));
    expect(onBlockedChange).toHaveBeenCalledWith(true);
    // The overflow now offers "Débloquer".
    await user.click(await screen.findByRole('button', { name: /plus d'actions sur le profil de théo m\./i }));
    expect(await screen.findByRole('menuitem', { name: /débloquer théo m\./i })).toBeInTheDocument();
  });

  // ── MC-8 (D12): connect CTA driven by connectionState ─────────────────────
  describe('connect CTA reflects connectionState', () => {
    it('none → "Se connecter" sends a request and flips to "Demande envoyée"', async () => {
      const user = userEvent.setup();
      render(<ProfileActions profile={{ ...profile, connectionState: 'none' } as unknown as ProfileResponse} account={account} />);
      await user.click(screen.getByRole('button', { name: /se connecter/i }));
      expect(sendConnectionRequest).toHaveBeenCalledWith('theo-1');
      expect(await screen.findByText('Demande envoyée')).toBeInTheDocument();
    });

    it('pending_out → "Annuler la demande" withdraws and flips back to "Se connecter"', async () => {
      const user = userEvent.setup();
      render(<ProfileActions profile={{ ...profile, connectionState: 'pending_out' } as unknown as ProfileResponse} account={account} />);
      expect(screen.getByText('Demande envoyée')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /annuler la demande/i }));
      expect(withdrawConnectionRequest).toHaveBeenCalledWith('theo-1');
      expect(await screen.findByRole('button', { name: /se connecter/i })).toBeInTheDocument();
    });

    it('pending_in → "Répondre" links to /contacts', () => {
      render(<ProfileActions profile={{ ...profile, connectionState: 'pending_in' } as unknown as ProfileResponse} account={account} />);
      expect(screen.getByRole('link', { name: /répondre/i })).toHaveAttribute('href', '/contacts');
    });

    it('connected → single "Connecté" button that swaps to "Se déconnecter" on hover and disconnects', async () => {
      const user = userEvent.setup();
      render(<ProfileActions profile={{ ...profile, connectionState: 'connected' } as unknown as ProfileResponse} account={account} />);
      // Rest label is "Connecté" + check pictogram (green); the action (accessible name) is "Se déconnecter".
      expect(screen.getByText('Connecté')).toBeInTheDocument();
      const btn = screen.getByRole('button', { name: /se déconnecter de théo m\./i });
      // Hover swaps the visible label to the undo action.
      await user.hover(btn);
      expect(screen.getByText('Se déconnecter')).toBeInTheDocument();
      // Clicking disconnects and flips back to "Se connecter".
      await user.click(btn);
      expect(removeContact).toHaveBeenCalledWith('theo-1');
      expect(await screen.findByRole('button', { name: /se connecter/i })).toBeInTheDocument();
    });

    it('pending_out button swaps "Demande envoyée" → "Annuler la demande" on hover', async () => {
      const user = userEvent.setup();
      render(<ProfileActions profile={{ ...profile, connectionState: 'pending_out' } as unknown as ProfileResponse} account={account} />);
      expect(screen.getByText('Demande envoyée')).toBeInTheDocument();
      await user.hover(screen.getByRole('button', { name: /annuler la demande/i }));
      expect(screen.getByText('Annuler la demande')).toBeInTheDocument();
    });

    it('soft-block: blocking a connected profile removes the connection CTA', async () => {
      const user = userEvent.setup();
      render(<ProfileActions profile={{ ...profile, connectionState: 'connected' } as unknown as ProfileResponse} account={account} />);
      expect(screen.getByText('Connecté')).toBeInTheDocument();
      // Block via the overflow → confirm modal.
      await user.click(screen.getByRole('button', { name: /plus d'actions sur le profil de théo m\./i }));
      await user.click(await screen.findByRole('menuitem', { name: /^bloquer théo m\.$/i }));
      const dialog = await screen.findByRole('dialog', { name: /bloquer théo m\./i });
      await user.click(within(dialog).getByRole('button', { name: 'Bloquer' }));
      // The connection is severed: no "Connecté", no connect/disconnect button at all.
      expect(await screen.findByText('Compte bloqué.')).toBeInTheDocument();
      expect(screen.queryByText('Connecté')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /se (dé)?connecter/i })).not.toBeInTheDocument();
    });
  });
});
