// DR-6 / DR-9 — illustration action card (redesign P19 aside): J'aime / Ma liste toggles + the ⋯ menu.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IllustrationDetail, AccountSummary } from '@encre-et-plume/shared';
import IllustrationActions from '../components/illustration/IllustrationActions';

const push = vi.fn();
vi.mock('../lib/session', () => ({ useSession: () => ({ account: null, loading: false }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    getReactionState: vi.fn().mockResolvedValue({}),
    likeReaction: vi.fn(),
    unlikeReaction: vi.fn(),
    saveReaction: vi.fn(),
    unsaveReaction: vi.fn(),
  };
});

import * as api from '../lib/api';

const detail: IllustrationDetail = {
  id: 'dr5-illus-1',
  title: 'Pluie de Néons',
  description: null,
  category: 'process',
  categoryLabel: 'Process',
  genres: [],
  hashtags: [],
  image: null,
  dimensionsLabel: null,
  tools: null,
  license: '© Tous droits réservés',
  likeCount: 3400,
  publishedAt: null,
  artist: { id: 'a1', name: 'Yuki Moreau', slug: 'dr1-yuki-moreau', role: 'Dessin', city: 'Lyon', avatar: null },
  is18plus: false,
  collections: [],
};

const admin: AccountSummary = { id: 'u1', slug: 'admin-1', displayName: 'Admin', role: 'admin', verified: true } as AccountSummary;

const reader: AccountSummary = { id: 'u2', slug: 'lecteur-1', displayName: 'Lecteur', role: 'utilisateur', verified: true } as AccountSummary;

describe('IllustrationActions (DR-6 / DR-9)', () => {
  beforeEach(() => {
    push.mockClear();
    vi.mocked(api.getReactionState).mockResolvedValue({});
  });

  it('anonymous like / Ma liste / Signaler route to sign-in (F-1)', async () => {
    const user = userEvent.setup();
    render(<IllustrationActions detail={detail} account={null} />);
    await user.click(screen.getByRole('button', { name: "J'aime" }));
    expect(push).toHaveBeenCalledWith('/connexion?redirect=%2F');
    push.mockClear();
    await user.click(screen.getByRole('button', { name: 'Ajouter à ma liste' }));
    expect(push).toHaveBeenCalledWith('/connexion?redirect=%2F');
    push.mockClear();
    await user.click(screen.getByRole('button', { name: "Plus d'actions" }));
    await user.click(screen.getByRole('menuitem', { name: /Signaler/ }));
    expect(push).toHaveBeenCalledWith('/connexion?redirect=%2F');
  });

  it('authed Signaler opens the report modal', async () => {
    const user = userEvent.setup();
    render(<IllustrationActions detail={detail} account={reader} />);
    await user.click(screen.getByRole('button', { name: "Plus d'actions" }));
    await user.click(screen.getByRole('menuitem', { name: /Signaler/ }));
    expect(await screen.findByRole('dialog', { name: 'Signaler' })).toBeInTheDocument();
  });

  it('MR-1: « Soutenir Yuki » leads to the artist\'s support page (not offered to the artist)', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<IllustrationActions detail={detail} account={null} />);
    await user.click(screen.getByRole('button', { name: "Plus d'actions" }));
    await user.click(screen.getByRole('menuitem', { name: 'Soutenir Yuki' }));
    expect(push).toHaveBeenCalledWith('/soutenir/profil/dr1-yuki-moreau');
    unmount();

    render(<IllustrationActions detail={detail} account={{ ...reader, id: 'a1' } as AccountSummary} />);
    await user.click(screen.getByRole('button', { name: "Plus d'actions" }));
    expect(screen.queryByRole('menuitem', { name: 'Soutenir Yuki' })).not.toBeInTheDocument();
  });

  it('the ⋯ menu offers the visitor entries, and the owner entries only to the owner', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<IllustrationActions detail={detail} account={reader} />);
    await user.click(screen.getByRole('button', { name: "Plus d'actions" }));
    expect(screen.getByRole('menuitem', { name: 'Copier le lien' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Voir les autres illustrations de Yuki' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: "Modifier l'illustration" })).not.toBeInTheDocument();
    unmount();

    const owner = { ...reader, id: 'a1' } as AccountSummary;
    const onEdit = vi.fn();
    const onManage = vi.fn();
    render(<IllustrationActions detail={detail} account={owner} onEdit={onEdit} onManageCollections={onManage} />);
    await user.click(screen.getByRole('button', { name: "Plus d'actions" }));
    expect(screen.queryByRole('menuitem', { name: /Signaler/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: "Modifier l'illustration" }));
    expect(onEdit).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: "Plus d'actions" }));
    await user.click(screen.getByRole('menuitem', { name: /Gérer les collections/ }));
    expect(onManage).toHaveBeenCalled();
  });

  it('"Voir les autres illustrations" opens the Galerie artist facet', async () => {
    const user = userEvent.setup();
    render(<IllustrationActions detail={detail} account={null} />);
    await user.click(screen.getByRole('button', { name: "Plus d'actions" }));
    await user.click(screen.getByRole('menuitem', { name: 'Voir les autres illustrations de Yuki' }));
    expect(push).toHaveBeenCalledWith('/galerie?artist=dr1-yuki-moreau');
  });

  it('DR-9: J\'aime toggles aria-pressed and reports the new count (shown in the byline)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.likeReaction).mockResolvedValue({ active: true, count: 3401 });
    const onLikeCount = vi.fn();
    render(<IllustrationActions detail={detail} account={reader} onLikeCount={onLikeCount} />);

    const likeBtn = screen.getByRole('button', { name: "J'aime" });
    await user.click(likeBtn);
    expect(likeBtn).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(onLikeCount).toHaveBeenLastCalledWith(3401));
    expect(screen.getByRole('button', { name: 'Retirer le j\'aime' })).toBeInTheDocument();
    expect(api.likeReaction).toHaveBeenCalledWith({ targetType: 'illustration', targetId: 'dr5-illus-1' });
  });

  it('DR-9: Ma liste toggles saved state (no count shown)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.saveReaction).mockResolvedValue({ active: true, count: 1 });
    render(<IllustrationActions detail={detail} account={reader} />);

    const saveBtn = screen.getByRole('button', { name: 'Ajouter à ma liste' });
    await user.click(saveBtn);
    expect(saveBtn).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retirer de ma liste' })).toBeInTheDocument());
    expect(api.saveReaction).toHaveBeenCalledWith({ targetType: 'illustration', targetId: 'dr5-illus-1' });
  });

  it('DR-9 UI: "Ma liste" swaps the plus icon for a check icon when toggled on', async () => {
    const user = userEvent.setup();
    vi.mocked(api.saveReaction).mockResolvedValue({ active: true, count: 1 });
    render(<IllustrationActions detail={detail} account={reader} />);

    const saveBtn = screen.getByRole('button', { name: 'Ajouter à ma liste' });
    expect(saveBtn).toHaveTextContent('Ma liste');
    await user.click(saveBtn);

    const toggledBtn = screen.getByRole('button', { name: 'Retirer de ma liste' });
    expect(toggledBtn).toHaveTextContent('Ma liste');
    expect(toggledBtn.className).toContain('ep-btn-primary');
    expect(toggledBtn.querySelector('svg')).toHaveClass('ep-icon-pop');
  });

  it('DR-9: a rejected like toggle reverts and shows an inline error', async () => {
    const user = userEvent.setup();
    vi.mocked(api.likeReaction).mockRejectedValue(new Error('boom'));
    render(<IllustrationActions detail={detail} account={reader} />);

    await user.click(screen.getByRole('button', { name: "J'aime" }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: "J'aime" })).toHaveAttribute('aria-pressed', 'false');
  });
});
