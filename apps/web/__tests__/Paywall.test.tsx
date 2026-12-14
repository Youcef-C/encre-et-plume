import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import Paywall from '../components/lecteur/Paywall';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

describe('Paywall (DR-4 FE-6 / F8)', () => {
  const onClose = vi.fn();

  beforeEach(() => vi.clearAllMocks());

  it('shows the locked-chapter heading and a support/subscription CTA', () => {
    render(<Paywall chapter={{ number: 4, title: null }} workSlug="lames-de-brume" onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: /Chapitre verrouillé/ })).toBeInTheDocument();
    expect(screen.getByText('Ch. 4')).toBeInTheDocument();
    // « Soutenir » deep-links to the work page's support card; « Retour à la série » to the work.
    expect(screen.getByRole('link', { name: 'Soutenir' })).toHaveAttribute('href', '/oeuvre/lames-de-brume#soutenir');
    expect(screen.getByRole('link', { name: 'Retour à la série' })).toHaveAttribute('href', '/oeuvre/lames-de-brume');
  });

  it('names the chapter in the eyebrow when it has a title', () => {
    render(<Paywall chapter={{ number: 13, title: 'Le fond du bassin' }} workSlug="lames-de-brume" onClose={onClose} />);
    expect(screen.getByText(partsText('Ch. 13 Le fond du bassin'))).toBeInTheDocument();
  });

  it('the close button fires onClose', () => {
    render(<Paywall chapter={{ number: 4, title: null }} workSlug="lames-de-brume" onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fermer' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('pressing Escape fires onClose', () => {
    render(<Paywall chapter={{ number: 4, title: null }} workSlug="lames-de-brume" onClose={onClose} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
