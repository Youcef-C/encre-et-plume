// DR-6 FE-T2 (FE-2, FE-9, FE-10, FE-11) — artwork viewer (redesign P19 frame), fullscreen, admin bar.
// The J'aime / Ma liste actions moved to IllustrationActions (see IllustrationActions.test.tsx).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IllustrationDetail, AccountSummary } from '@encre-et-plume/shared';
import IllustrationViewer from '../components/illustration/IllustrationViewer';

const push = vi.fn();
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

describe('IllustrationViewer (DR-6)', () => {
  beforeEach(() => {
    push.mockClear();
    vi.mocked(api.getReactionState).mockResolvedValue({});
  });

  it('has an artwork image role with an accessible label (FE-11)', () => {
    render(<IllustrationViewer detail={detail} account={null} />);
    expect(screen.getByRole('img', { name: 'Pluie de Néons' })).toBeInTheDocument();
  });

  it('opens the fullscreen overlay and closes it with Escape (FE-2, FE-10)', async () => {
    const user = userEvent.setup();
    render(<IllustrationViewer detail={detail} account={null} />);
    await user.click(screen.getByRole('button', { name: 'Voir en plein écran' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('preview shows a real image centered/cover; fullscreen shows it whole with contain (2026-07-09)', async () => {
    const user = userEvent.setup();
    const withImage = { ...detail, image: 'https://cdn.example/pluie.png' };
    render(<IllustrationViewer detail={withImage} account={null} />);
    // inline preview: fills the frame but centred (not top-left cropped)
    const preview = screen.getByRole('img', { name: 'Pluie de Néons' });
    expect(preview).toHaveStyle({ backgroundSize: 'cover', backgroundPosition: 'center' });
    // fullscreen: a real <img>, contained, with the border on the image itself so it hugs the edges
    await user.click(screen.getByRole('button', { name: 'Voir en plein écran' }));
    const full = within(screen.getByRole('dialog')).getByRole('img', { name: 'Pluie de Néons' });
    expect(full.tagName).toBe('IMG');
    expect(full).toHaveAttribute('src', 'https://cdn.example/pluie.png');
    expect(full).toHaveStyle({ objectFit: 'contain', border: '1px solid var(--line)' });
  });

  it('shows the admin moderation bar only for admins (FE-9)', () => {
    const { rerender } = render(<IllustrationViewer detail={detail} account={null} />);
    expect(screen.queryByText('MODÉRATION')).not.toBeInTheDocument();
    rerender(<IllustrationViewer detail={detail} account={admin} />);
    expect(screen.getByText('MODÉRATION')).toBeInTheDocument();
  });
});
