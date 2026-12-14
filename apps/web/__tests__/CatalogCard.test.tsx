import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { CatalogWorkCard } from '@encre-et-plume/shared';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import CatalogCard from '../components/catalog/CatalogCard';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

const base: CatalogWorkCard = {
  id: '1',
  slug: 'lames-de-brume',
  title: 'Lames de Brume',
  genre: 'Seinen',
  chapterCount: 12,
  likeCount: 3400,
  complete: true,
  format: 'Manga',
  cover: null,
  is18plus: false,
};

describe('CatalogCard (DR-2 FE-6)', () => {
  it('links to /oeuvre/[slug] (F14)', () => {
    render(<CatalogCard work={base} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/oeuvre/lames-de-brume');
  });

  it('renders title and the redesign meta « Genre · N ch. » (no ♥ count on the tile)', () => {
    render(<CatalogCard work={base} />);
    expect(screen.getByText('Lames de Brume')).toBeInTheDocument();
    expect(screen.getByText(partsText('Seinen 12 ch.'))).toBeInTheDocument();
    expect(screen.getByRole('link')).not.toHaveTextContent('3,4k');
  });

  it('shows the "Complet" badge when complete', () => {
    render(<CatalogCard work={base} />);
    expect(screen.getByText(/Complet/)).toBeInTheDocument();
  });

  it('hides the "Complet" badge when not complete', () => {
    render(<CatalogCard work={{ ...base, complete: false }} />);
    expect(screen.queryByText(/Complet/)).not.toBeInTheDocument();
  });

  it('shows the "Roman" badge for roman format', () => {
    render(<CatalogCard work={{ ...base, format: 'Roman' }} />);
    expect(screen.getByText('Roman')).toBeInTheDocument();
  });

  it('hides the "Roman" badge for other formats', () => {
    render(<CatalogCard work={base} />);
    expect(screen.queryByText('Roman')).not.toBeInTheDocument();
  });

  // ── DR-10: 18+ blur + badge ──────────────────────────────────────────────────

  it('blurs the cover and shows an "18+" badge for an 18+ work (anon viewer, never cleared)', () => {
    render(<CatalogCard work={{ ...base, is18plus: true }} />);
    expect(screen.getByLabelText('Œuvre 18+')).toBeInTheDocument();
  });

  it('does not blur or badge a non-18+ work', () => {
    render(<CatalogCard work={base} />);
    expect(screen.queryByLabelText('Œuvre 18+')).not.toBeInTheDocument();
  });

  // QA round-1 regression: the 18+ overlay must never change the cover box's own declared
  // height/width, or its title/meta siblings shift into the next grid row.
  // Owner request (2026-12-13): a portrait manga-cover frame. The box's size comes from its own
  // aspect-ratio, never from a stretched parent, so the 18+ overlay cannot push the title down.
  it('QA round-1 regression: the cover box is a 3/4 portrait frame with no height of its own, even when is18plus', () => {
    render(<CatalogCard work={{ ...base, is18plus: true }} />);
    const cover = screen.getByTestId('catalog-cover');
    expect(cover.style.aspectRatio).toBe('3 / 4');
    expect(cover.style.height).toBe('');
  });

  it('a real cover fills the frame (cover, centred); a missing one shows the hatch', () => {
    const { rerender } = render(<CatalogCard work={{ ...base, cover: 'https://cdn/c.jpg' }} />);
    const cover = screen.getByTestId('catalog-cover');
    expect(cover.style.backgroundImage).toContain('https://cdn/c.jpg');
    expect(cover.style.backgroundSize).toBe('cover');
    expect(cover.style.backgroundPosition).toBe('center');
    rerender(<CatalogCard work={base} />);
    expect(screen.getByTestId('catalog-cover').style.backgroundImage).toBe('var(--hatch-fill)');
  });

  it('list layout: a 52px 3/4 cover beside the title and meta', () => {
    render(<CatalogCard work={base} layout="list" />);
    const cover = screen.getByTestId('catalog-cover');
    expect(cover.style.width).toBe('52px');
    expect(cover.style.aspectRatio).toBe('3 / 4');
    expect(screen.getByRole('link')).toHaveTextContent(/Lames de Brume.*Seinen 12 ch\..*Complet/);
  });

  it('the cover box is the Link\'s direct first child (Cover18Overlay adds no wrapping element)', () => {
    render(<CatalogCard work={{ ...base, is18plus: true }} />);
    const link = screen.getByRole('link');
    expect(link.firstElementChild).toBe(screen.getByTestId('catalog-cover'));
  });
});
