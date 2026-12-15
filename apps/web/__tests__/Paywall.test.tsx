import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: null, loading: false }) }));
vi.mock('../lib/api', () => ({ getSupportTiers: vi.fn(), createSubscription: vi.fn() }));

import * as api from '../lib/api';
import Paywall from '../components/lecteur/Paywall';

const WORK = { id: 'w1', slug: 'lames-de-brume', title: 'Lame de fond' };
const tiersPage = {
  scope: 'project' as const,
  scopeId: 'w1',
  canEdit: false,
  mySubscription: null,
  acceptsDonations: true,
  tiers: [
    { id: 't2', name: 'Équipage', priceCents: 800, perks: ['Le salon privé'], popular: false, order: 1, subscriberCount: 0 },
    { id: 't1', name: 'Marin', priceCents: 300, perks: ['Les chapitres 7 jours avant leur sortie'], popular: false, order: 0, subscriberCount: 0 },
  ],
};

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

describe('Paywall (DR-4 FE-6 / F8)', () => {
  const onClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getSupportTiers).mockResolvedValue(tiersPage);
  });

  it('shows the locked-chapter heading and a support/subscription CTA', () => {
    render(<Paywall chapter={{ number: 4, title: null }} work={WORK} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: /Chapitre verrouillé/ })).toBeInTheDocument();
    expect(screen.getByText('Ch. 4')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Soutenir' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Retour à la série' })).toHaveAttribute('href', '/oeuvre/lames-de-brume');
  });

  it('MR-1: draws the entry tier box (« 3 € / mois » + its name, one perk line) and « Soutenir » opens the chooser', async () => {
    render(<Paywall chapter={{ number: 4, title: null }} work={WORK} onClose={onClose} />);
    expect(await screen.findByText('3 € / mois')).toBeInTheDocument();
    expect(screen.getByText('Marin')).toBeInTheDocument();
    expect(screen.getByText('Les chapitres 7 jours avant leur sortie.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Soutenir' }));
    expect(await screen.findByRole('dialog', { name: 'Soutenir Lame de fond' })).toBeInTheDocument();
    // Escape closes the chooser, not the paywall under it.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('names the chapter in the eyebrow when it has a title', () => {
    render(<Paywall chapter={{ number: 13, title: 'Le fond du bassin' }} work={WORK} onClose={onClose} />);
    expect(screen.getByText(partsText('Ch. 13 Le fond du bassin'))).toBeInTheDocument();
  });

  it('the close button fires onClose', () => {
    render(<Paywall chapter={{ number: 4, title: null }} work={WORK} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fermer' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('pressing Escape fires onClose', () => {
    render(<Paywall chapter={{ number: 4, title: null }} work={WORK} onClose={onClose} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
