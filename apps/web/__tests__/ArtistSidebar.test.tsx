// DR-6 FE-T4 (FE-6, FE-7, FE-8, FE-11) — sidebar: artist card, Détails, more-by-artist.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IllustrationArtist, GalleryIllustrationCard } from '@encre-et-plume/shared';
import ArtistSidebar from '../components/illustration/ArtistSidebar';

const push = vi.fn();
vi.mock('../lib/session', () => ({ useSession: () => ({ account: null, loading: false }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

const linkedArtist: IllustrationArtist = {
  id: 'a1',
  name: 'Yuki Moreau',
  slug: 'dr1-yuki-moreau',
  role: 'Dessin',
  city: 'Lyon',
  avatar: null,
};

const unlinkedArtist: IllustrationArtist = {
  id: null,
  name: 'Sasha N.',
  slug: null,
  role: 'Dessin',
  city: null,
  avatar: null,
};

const more: GalleryIllustrationCard[] = [
  {
    id: 'dr5-illus-3',
    title: 'Étude d’encre #7',
    artistName: 'Yuki Moreau',
    artistSlug: 'dr1-yuki-moreau',
    category: 'process',
    categoryLabel: 'Process',
    likeCount: 1300,
    thumbnail: null,
    is18plus: false,
  },
];

describe('ArtistSidebar (DR-6)', () => {
  beforeEach(() => push.mockClear());

  it('links the artist name when slug is present (FE-6)', () => {
    render(
      <ArtistSidebar
        artist={linkedArtist}
        categoryLabel="Process"
        publishedAt="2026-06-12T00:00:00.000Z"
        dimensionsLabel="2480 × 3508"
        tools="Encre · CSP"
        license="© Tous droits réservés"
        more={more}
        account={null}
      />,
    );
    expect(screen.getByRole('link', { name: 'Yuki Moreau' })).toHaveAttribute('href', '/dr1-yuki-moreau');
  });

  it('renders plain text (no link) when the artist has no slug', () => {
    render(
      <ArtistSidebar
        artist={unlinkedArtist}
        categoryLabel="Fan-art"
        publishedAt={null}
        dimensionsLabel={null}
        tools={null}
        license="© Tous droits réservés"
        more={[]}
        account={null}
      />,
    );
    expect(screen.queryByRole('link', { name: 'Sasha N.' })).not.toBeInTheDocument();
    expect(screen.getByText('Sasha N.')).toBeInTheDocument();
  });

  it('renders Détails rows with "—" fallback for null tools/dimensions (FE-7)', () => {
    render(
      <ArtistSidebar
        artist={unlinkedArtist}
        categoryLabel="Fan-art"
        publishedAt={null}
        dimensionsLabel={null}
        tools={null}
        license="© Tous droits réservés"
        more={[]}
        account={null}
      />,
    );
    expect(screen.getByText('Fan-art')).toBeInTheDocument();
    expect(screen.getByText('Pas encore')).toBeInTheDocument();
    expect(screen.getByText('Non renseignées')).toBeInTheDocument();
    expect(screen.getByText('Non renseignés')).toBeInTheDocument();
  });

  it('renders focusable more-by-artist cards, hidden when empty (FE-8, FE-11)', () => {
    render(
      <ArtistSidebar
        artist={linkedArtist}
        categoryLabel="Process"
        publishedAt="2026-06-12T00:00:00.000Z"
        dimensionsLabel="2480 × 3508"
        tools="Encre · CSP"
        license="© Tous droits réservés"
        more={more}
        account={null}
      />,
    );
    expect(screen.getByRole('link', { name: /Étude d.encre #7/ })).toHaveAttribute('href', '/illustration/dr5-illus-3');
  });

  // CS-13 / DR-6 — "Tout voir" (redesign copy) links to the catalogue filtered to that artist's illustrations.
  it('renders a "Tout voir" link to /galerie?artist=<slug> when the artist is linked', () => {
    render(
      <ArtistSidebar
        artist={linkedArtist}
        categoryLabel="Process"
        publishedAt="2026-06-12T00:00:00.000Z"
        dimensionsLabel="2480 × 3508"
        tools="Encre · CSP"
        license="© Tous droits réservés"
        more={more}
        account={null}
      />,
    );
    expect(screen.getByRole('link', { name: /Tout voir/ })).toHaveAttribute(
      'href',
      '/galerie?artist=dr1-yuki-moreau',
    );
  });

  it('omits "Tout voir" when the artist has no slug', () => {
    render(
      <ArtistSidebar
        artist={{ ...unlinkedArtist }}
        categoryLabel="Process"
        publishedAt={null}
        dimensionsLabel={null}
        tools={null}
        license="© Tous droits réservés"
        more={[{ ...more[0], id: 'x', artistSlug: null }]}
        account={null}
      />,
    );
    expect(screen.queryByRole('link', { name: /Tout voir/ })).not.toBeInTheDocument();
  });

  it('hides the more-by-artist section entirely when empty', () => {
    render(
      <ArtistSidebar
        artist={linkedArtist}
        categoryLabel="Process"
        publishedAt="2026-06-12T00:00:00.000Z"
        dimensionsLabel="2480 × 3508"
        tools="Encre · CSP"
        license="© Tous droits réservés"
        more={[]}
        account={null}
      />,
    );
    expect(screen.queryByText('Ses autres illustrations')).not.toBeInTheDocument();
  });

  // ── DR-12 (2026-07-09): sidebar refinement slots ──────────────────────────────
  it('renders actions first, belowDetails right after Détails, editAction in its own « Si c\'est la vôtre » card', () => {
    render(
      <ArtistSidebar
        artist={linkedArtist}
        categoryLabel="Process"
        publishedAt="2026-06-12T00:00:00.000Z"
        dimensionsLabel="2480 × 3508"
        tools="Encre · CSP"
        license="© Tous droits réservés"
        more={more}
        account={null}
        actions={<div>ACTIONS</div>}
        editAction={<button type="button">EDIT_ACTION</button>}
        belowDetails={<div>BELOW_CONTENT</div>}
      />,
    );
    const actions = screen.getByText('ACTIONS');
    const details = screen.getByText('Détails');
    const editBtn = screen.getByText('EDIT_ACTION');
    const below = screen.getByText('BELOW_CONTENT');
    const ownerHeading = screen.getByText("Si c'est la vôtre");
    const moreHeading = screen.getByText('Ses autres illustrations');

    const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(actions, details)).toBe(true);
    // editAction lives inside the « Si c'est la vôtre » card, not the Détails card.
    expect(ownerHeading.parentElement).toContainElement(editBtn);
    expect(details.parentElement).not.toContainElement(editBtn);
    // Order: Détails → belowDetails → owner card → more-by-artist.
    expect(follows(details, below)).toBe(true);
    expect(follows(below, ownerHeading)).toBe(true);
    expect(follows(ownerHeading, moreHeading)).toBe(true);
  });

  it('hides Suivre / Message on the artist\'s own illustration', () => {
    render(
      <ArtistSidebar
        artist={linkedArtist}
        categoryLabel="Process"
        publishedAt={null}
        dimensionsLabel={null}
        tools={null}
        license="© Tous droits réservés"
        more={[]}
        account={{ id: linkedArtist.id } as never}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Suivre' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Message' })).not.toBeInTheDocument();
  });

  it('anonymous Suivre routes to sign-in (F-1)', async () => {
    const user = userEvent.setup();
    render(
      <ArtistSidebar
        artist={linkedArtist}
        categoryLabel="Process"
        publishedAt="2026-06-12T00:00:00.000Z"
        dimensionsLabel="2480 × 3508"
        tools="Encre · CSP"
        license="© Tous droits réservés"
        more={more}
        account={null}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Suivre/ }));
    expect(push).toHaveBeenCalledWith('/connexion?redirect=%2F');
  });
});
