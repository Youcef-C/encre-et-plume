import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ScheduledRelease } from '@encre-et-plume/shared';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import ScheduledReleases from '../components/ScheduledReleases';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

const now = new Date('2026-06-18T00:00:00.000Z');
const items: ScheduledRelease[] = [
  { id: 'c1', workId: 'w1', workSlug: 'lames-de-brume', workTitle: 'Lames de Brume', chapterNumber: 2, genre: 'Seinen', releaseAt: '2026-06-19T18:00:00.000Z' },
  { id: 'c2', workId: 'w2', workSlug: 'onibi', workTitle: 'Onibi', chapterNumber: 7, genre: 'Fantastique', releaseAt: '2026-06-22T12:00:00.000Z' },
];

describe('ScheduledReleases — « Sorties de la semaine »', () => {
  it('renders the head and the « Calendrier » link', () => {
    render(<ScheduledReleases items={items} now={now} />);
    expect(screen.getByRole('heading', { name: 'Sorties de la semaine' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Calendrier' })).toHaveAttribute('href', '/calendrier');
  });

  it('renders title, « Ch. N · genre » and the countdown', () => {
    render(<ScheduledReleases items={items} now={now} />);
    expect(screen.getByText('Lames de Brume')).toBeInTheDocument();
    expect(screen.getByText(partsText('Ch. 2 Seinen dans 2 j'))).toBeInTheDocument();
  });

  it('each card links to the work page', () => {
    render(<ScheduledReleases items={items} now={now} />);
    expect(screen.getByText('Onibi').closest('a')).toHaveAttribute('href', '/oeuvre/onibi');
  });
});
