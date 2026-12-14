import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TalentDto, TalentsResponse } from '@encre-et-plume/shared';

vi.mock('../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/api')>()), getTalents: vi.fn() }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import * as api from '../lib/api';
import TalentRadarClient from '../components/espace-editeur/TalentRadarClient';

const talent = (over: Partial<TalentDto> = {}): TalentDto => ({
  creatorId: 't1', slug: 'yuki-moreau', name: 'Yuki Moreau', avatar: null, role: 'dessinateur', city: 'Lyon', abonnes: 1240,
  growth30d: 38, completedWorks: 3, editorialCompatibility: 91, shortlisted: false, ...over,
});
const page = (items: TalentDto[], total = items.length): TalentsResponse => ({ items, total, page: 1, pageSize: 20 });
const lastQuery = () => vi.mocked(api.getTalents).mock.calls.at(-1)![0];

beforeEach(() => {
  vi.mocked(api.getTalents).mockReset();
});

describe('TalentRadarClient (PE-2)', () => {
  it('shows the ranked rows with labelled metrics, default sort growth descending', async () => {
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    expect(await screen.findByRole('link', { name: 'Yuki Moreau' })).toHaveAttribute('href', '/yuki-moreau');
    expect(screen.getByText('Dessin')).toBeInTheDocument();
    expect(screen.getByLabelText('Croissance sur 30 jours : plus 38 pour cent')).toBeInTheDocument();
    expect(screen.getByLabelText('Compatibilité avec votre ligne éditoriale : 91 pour cent')).toBeInTheDocument();
    expect(screen.getByText('3 œuvres')).toBeInTheDocument();
    expect(lastQuery().get('sort')).toBe('growth');
    expect(lastQuery().get('order')).toBe('desc');
  });

  it('hides the compatibility when the editor declared no editorial line', async () => {
    vi.mocked(api.getTalents).mockResolvedValue(page([talent({ editorialCompatibility: null })]));
    render(<TalentRadarClient />);
    await screen.findByRole('link', { name: 'Yuki Moreau' });
    expect(screen.queryByText('ligne éditoriale')).not.toBeInTheDocument();
  });

  it('toggles the sort direction and refetches', async () => {
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    await screen.findByRole('link', { name: 'Yuki Moreau' });
    await userEvent.click(screen.getByRole('button', { name: /Ordre décroissant/ }));
    await waitFor(() => expect(lastQuery().get('order')).toBe('asc'));
  });

  it('keeps the previous rows (busy) while a filter refetches, no skeleton', async () => {
    vi.mocked(api.getTalents).mockResolvedValueOnce(page([talent()]));
    render(<TalentRadarClient />);
    await screen.findByRole('link', { name: 'Yuki Moreau' });
    vi.mocked(api.getTalents).mockReturnValue(new Promise(() => {}));
    await userEvent.click(screen.getByRole('button', { name: /Ordre décroissant/ }));
    expect(screen.getByRole('link', { name: 'Yuki Moreau' })).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Chargement des talents' })).not.toBeInTheDocument();
  });

  it('empty state', async () => {
    vi.mocked(api.getTalents).mockResolvedValue(page([]));
    render(<TalentRadarClient />);
    expect(await screen.findByText('Aucun talent ne correspond à ces filtres.')).toBeInTheDocument();
  });

  it('shows the skeleton, not a blank area, when a refetch follows an empty result', async () => {
    vi.mocked(api.getTalents).mockResolvedValueOnce(page([]));
    render(<TalentRadarClient />);
    await screen.findByText('Aucun talent ne correspond à ces filtres.');
    vi.mocked(api.getTalents).mockReturnValue(new Promise(() => {}));
    await userEvent.click(screen.getByRole('button', { name: /Ordre décroissant/ }));
    expect(await screen.findByRole('status', { name: 'Chargement des talents' })).toBeInTheDocument();
  });

  it('terminal error offers a retry', async () => {
    vi.mocked(api.getTalents).mockRejectedValueOnce({ statusCode: 403, message: 'Interdit' }).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    await userEvent.click(await screen.findByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('link', { name: 'Yuki Moreau' })).toBeInTheDocument();
  });

  it('pages through results', async () => {
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()], 45));
    render(<TalentRadarClient />);
    await screen.findByText('Page 1 sur 3');
    await userEvent.click(screen.getByRole('button', { name: 'Suivant' }));
    await waitFor(() => expect(lastQuery().get('page')).toBe('2'));
  });
});
