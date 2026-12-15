import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../lib/api', () => ({
  getProfile: vi.fn(),
  getProfilePortfolio: vi.fn().mockResolvedValue([]),
  // DR-12: the "Œuvres publiées" tab now renders ProfileWorks which fetches this.
  getProfileCollections: vi.fn().mockResolvedValue({ collections: [], illustrations: [] }),
  getProfileReviews: vi.fn().mockResolvedValue({ items: [], nextCursor: null }), // F-3 « Avis »
  updateMyProfile: vi.fn(),
  signup: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  getMe: vi.fn(),
}));

import ProfileTabs from '../components/ProfileTabs';

// The page fetches the DR-12 payload once and hands the feed down (tab counts + panels).
const works = {
  state: 'ready' as const,
  data: { collections: [], illustrations: [] },
  error: null,
  retry: () => {},
};
const props = { slug: 'yuki', bio: null, works, ownerName: 'Yuki' };

describe('ProfileTabs', () => {
  beforeEach(() => vi.clearAllMocks());

  it('has role="tablist" with aria-label="Sections du profil"', () => {
    render(<ProfileTabs {...props} />);
    expect(
      screen.getByRole('tablist', { name: /sections du profil/i })
    ).toBeInTheDocument();
  });

  it('renders the 5 redesign tabs, with the published counts on Illustrations / Collections', () => {
    render(<ProfileTabs {...props} />);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Œuvres publiées',
      'Illustrations 0',
      'Collections 0',
      'À propos',
      'Avis',
    ]);
  });

  it('Œuvres publiées tab is selected by default', () => {
    render(<ProfileTabs {...props} />);
    expect(screen.getByRole('tab', { name: 'Œuvres publiées' })).toHaveAttribute('aria-selected', 'true');
  });

  it('other tabs are not selected by default', () => {
    render(<ProfileTabs {...props} />);
    const illustrationsTab = screen.getByRole('tab', { name: /illustrations/i });
    const avisTab = screen.getByRole('tab', { name: /avis/i });
    expect(illustrationsTab).toHaveAttribute('aria-selected', 'false');
    expect(avisTab).toHaveAttribute('aria-selected', 'false');
  });

  it('clicking a tab selects it', async () => {
    const user = userEvent.setup();
    render(<ProfileTabs {...props} />);
    const avisTab = screen.getByRole('tab', { name: /avis/i });
    await user.click(avisTab);
    expect(avisTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Œuvres publiées' })).toHaveAttribute('aria-selected', 'false');
  });

  it('ArrowRight moves to next tab', async () => {
    const user = userEvent.setup();
    render(<ProfileTabs {...props} />);
    screen.getByRole('tab', { name: 'Œuvres publiées' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: /illustrations/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('the F-5 portfolio lives in the Illustrations tab', async () => {
    const user = userEvent.setup();
    render(<ProfileTabs {...props} />);
    await user.click(screen.getByRole('tab', { name: /illustrations/i }));
    expect(screen.getByRole('heading', { name: 'Portfolio' })).toBeInTheDocument();
    expect(await screen.findByText("Aucune œuvre pour l'instant.")).toBeInTheDocument();
  });

  it('ArrowLeft wraps around to last tab from first', async () => {
    const user = userEvent.setup();
    render(<ProfileTabs {...props} />);
    screen.getByRole('tab', { name: 'Œuvres publiées' }).focus();
    await user.keyboard('{ArrowLeft}');
    const avisTab = screen.getByRole('tab', { name: /avis/i });
    expect(avisTab).toHaveAttribute('aria-selected', 'true');
  });

  it('the « Avis » tab lists the person’s published reviews (no « À venir » placeholder)', async () => {
    const user = userEvent.setup();
    render(<ProfileTabs {...props} />);
    await user.click(screen.getByRole('tab', { name: 'Avis' }));
    expect(await screen.findByText("Yuki n'a publié aucun avis pour l'instant.")).toBeInTheDocument();
    expect(screen.queryByText('À venir')).not.toBeInTheDocument();
  });

  it('renders "À propos" tab content with bio when provided', async () => {
    const user = userEvent.setup();
    render(<ProfileTabs {...props} bio="Ma biographie de test." />);
    await user.click(screen.getByRole('tab', { name: /à propos/i }));
    expect(screen.getByText('Ma biographie de test.')).toBeInTheDocument();
  });

  it('renders "Œuvres publiées" tab with the DR-12 grouping (empty copy when nothing published)', async () => {
    render(<ProfileTabs {...props} />);
    expect(await screen.findByText("Aucune œuvre publiée pour l'instant.")).toBeInTheDocument();
  });

  it('is controllable — the ⋯ menu switches the tab through `tab`', () => {
    render(<ProfileTabs {...props} tab="Collections" />);
    expect(screen.getByRole('tab', { name: /collections/i })).toHaveAttribute('aria-selected', 'true');
  });
});
