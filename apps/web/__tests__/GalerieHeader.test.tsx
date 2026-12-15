// DR-5 FE-5 — gallery header (redesign P6): "Galerie" + derived summary + "＋ Publier une
// illustration" CTA (auth-gated entry point into CS-3). The redesign drops the old subtitle.
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SessionContext } from '../lib/session';
import GalerieHeader from '../components/galerie/GalerieHeader';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

const summary = { illustrationCount: 14, artistCount: 7 };

function renderWithSession(account: unknown, loading = false) {
  return render(
    <SessionContext.Provider value={{ account: account as never, loading, refresh: async () => {}, logout: async () => {} }}>
      <GalerieHeader summary={summary} />
    </SessionContext.Provider>,
  );
}

describe('GalerieHeader (DR-5 FE-5)', () => {
  it('renders the derived "N illustrations · N artistes" summary (not the prototype literals)', () => {
    renderWithSession(null);
    expect(screen.getByText(partsText('14 illustrations 7 artistes'))).toBeInTheDocument();
  });

  it('renders the "Galerie" page heading', () => {
    renderWithSession(null);
    expect(screen.getByRole('heading', { level: 1, name: 'Galerie' })).toBeInTheDocument();
  });

  it('anonymous: the CTA gates to /connexion with the encoded wizard deep-link (CS-1)', () => {
    renderWithSession(null);
    expect(screen.getByRole('link', { name: '＋ Publier une illustration' })).toHaveAttribute(
      'href',
      `/connexion?redirect=${encodeURIComponent('/creer?type=illustration')}`,
    );
  });

  it('while the session loads, the CTA shows the signed-in target, never the sign-in page', () => {
    renderWithSession(null, true);
    expect(screen.getByRole('link', { name: '＋ Publier une illustration' })).toHaveAttribute('href', '/creer?type=illustration');
  });

  it('signed-in: the CTA deep-links into the wizard Illustration branch (/creer?type=illustration)', () => {
    renderWithSession({ id: 'u1' });
    expect(screen.getByRole('link', { name: '＋ Publier une illustration' })).toHaveAttribute(
      'href',
      '/creer?type=illustration',
    );
  });
});
