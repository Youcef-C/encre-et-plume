import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TrendsResponse } from '@encre-et-plume/shared';

vi.mock('../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/api')>()), getTrends: vi.fn() }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import * as api from '../lib/api';
import TrendsClient from '../components/espace-editeur/TrendsClient';

const data = (over: Partial<TrendsResponse> = {}): TrendsResponse => ({
  window: 30,
  risingGenres: [{ genre: 'Seinen', momentum: 24, reads: 1200 }],
  acceleratingTitles: [{ workId: 'w1', slug: 'les-marees', title: 'Les Marées', genre: 'Seinen', acceleration: 58, reads: 340 }],
  ...over,
});

beforeEach(() => vi.mocked(api.getTrends).mockReset());

describe('TrendsClient (PE-5)', () => {
  it('ranks genres and titles with the delta as text, 30 j by default', async () => {
    vi.mocked(api.getTrends).mockResolvedValue(data());
    render(<TrendsClient />);
    expect(await screen.findByRole('link', { name: 'Les Marées' })).toHaveAttribute('href', '/oeuvre/les-marees');
    expect(screen.getByLabelText('Plus 24 pour cent sur 30 jours')).toBeInTheDocument();
    expect(screen.getByLabelText('Plus 58 pour cent sur 30 jours')).toBeInTheDocument();
    expect(api.getTrends).toHaveBeenCalledWith(30);
    expect(screen.getByRole('button', { name: '30 j' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('refetches when the window changes', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getTrends).mockResolvedValue(data());
    render(<TrendsClient />);
    await screen.findByRole('link', { name: 'Les Marées' });
    await user.click(screen.getByRole('button', { name: '7 j' }));
    expect(api.getTrends).toHaveBeenLastCalledWith(7);
    expect(await screen.findByRole('button', { name: '7 j' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('empty state', async () => {
    vi.mocked(api.getTrends).mockResolvedValue(data({ risingGenres: [], acceleratingTitles: [] }));
    render(<TrendsClient />);
    expect(await screen.findByText('Pas encore assez de données pour dégager des tendances.')).toBeInTheDocument();
  });

  it('error with a retry', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getTrends).mockRejectedValueOnce({ statusCode: 403, message: 'Interdit' }).mockResolvedValue(data());
    render(<TrendsClient />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de charger les tendances.');
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('link', { name: 'Les Marées' })).toBeInTheDocument();
  });
});
