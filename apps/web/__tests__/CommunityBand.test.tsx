import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { CallCard } from '@encre-et-plume/shared';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import CommunityBand from '../components/CommunityBand';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

const call = (over: Partial<CallCard>) =>
  ({ id: 'k1', title: 'Série courte', tags: ['Tranche de vie'], authorName: 'Inès R.', closesInDays: 10, authorAvatar: null, seekingRoles: ['scenariste'], ...over }) as CallCard;

describe('CommunityBand — « Côté création »', () => {
  it('headlines the open calls seeking the dessin craft', () => {
    render(<CommunityBand data={{ calls: [], missingIllustrators: 1 }} />);
    expect(screen.getByRole('heading').textContent).toBe('Il manque le dessinà 1 scénario');
  });

  it('falls back to the community headline with no data (visitor)', () => {
    render(<CommunityBand data={null} />);
    expect(screen.getByRole('heading').textContent).toBe('Une histoire à raconter,un trait à poser ?');
    expect(screen.getByRole('link', { name: 'Publier une annonce' })).toHaveAttribute('href', '/appels');
  });

  it('marks a call closing within 3 days URGENT with the red « Répondre », others with their deadline', () => {
    render(
      <CommunityBand
        data={{ calls: [call({ id: 'a', closesInDays: 2, title: 'Encrage' }), call({ id: 'b', closesInDays: 12 })], missingIllustrators: 0 }}
      />,
    );
    expect(screen.getByText('urgent')).toHaveAttribute('data-urgent', 'true');
    expect(screen.getByRole('link', { name: "Répondre à l'annonce « Encrage »" })).toHaveClass('ep-btn-primary');
    expect(screen.getByText('clôture dans 12 j')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: "Répondre à l'annonce « Série courte »" })).toHaveClass('acc-ghost');
    expect(screen.getAllByText(partsText('Tranche de vie Inès R.'))).toHaveLength(2);
    expect(screen.getByText(partsText('Cherche scénario Série courte'))).toBeInTheDocument();
  });
});
