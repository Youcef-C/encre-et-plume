import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SubscriberMetrics, SubscriberRow, SubscribersResponse } from '@encre-et-plume/shared';

const { openDm } = vi.hoisted(() => ({ openDm: vi.fn() }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('../lib/messaging', () => ({ useMessaging: () => ({ openDm }) }));
vi.mock('../lib/api', () => ({ getSubscribers: vi.fn(), getSubscriberMetrics: vi.fn() }));

import * as api from '../lib/api';
import SubscribersSection from '../components/soutien/SubscribersSection';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const row = (over: Partial<SubscriberRow> = {}): SubscriberRow => ({
  id: 'sub-1',
  supporter: { id: 'acc-sasha', displayName: 'Sasha N.', slug: 'sasha-ink', avatar: null },
  tierName: 'Atelier',
  patron: true,
  since: ago(426 * DAY),
  monthlyCents: 2500,
  isNew: false,
  atRisk: false,
  ...over,
});

const ROWS: SubscriberRow[] = [
  row(),
  row({ id: 'sub-2', supporter: { id: 'acc-theo', displayName: 'Théo Lambert', slug: 'theolmbrt', avatar: null }, tierName: 'Mécène', monthlyCents: 1200, since: ago(2 * HOUR), isNew: true }),
  row({ id: 'sub-3', supporter: { id: 'acc-cam', displayName: 'Camille D.', slug: 'camd', avatar: null }, tierName: 'Apprentissage', patron: false, monthlyCents: 600, since: ago(335 * DAY), atRisk: true }),
  row({ id: 'sub-4', supporter: null, tierName: 'Lecture', patron: false, monthlyCents: 300, since: ago(12 * DAY), atRisk: true }),
];

const page = (over: Partial<SubscribersResponse> = {}): SubscribersResponse => ({
  counts: { all: 87, new: 9, patrons: 20, at_risk: 4 },
  totals: { recurring: 84, withAccess: 86 },
  items: ROWS,
  nextCursor: null,
  ...over,
});

const METRICS: SubscriberMetrics = {
  total: 87,
  tiers: [
    { id: 't1', name: 'Lecture', priceCents: 300, count: 41 },
    { id: 't2', name: 'Apprentissage', priceCents: 600, count: 26 },
    { id: 't3', name: 'Mécène', priceCents: 1200, count: 15 },
    { id: 't4', name: 'Atelier', priceCents: 2500, count: 5 },
  ],
  retentionRate: 96.6,
  churnRate: 3.4,
  periodDays: 30,
};

const renderIt = () => render(<SubscribersSection scope="project" scopeId="work-1" title="Lames de Brume" />);

describe('SubscribersSection (MR-4 roster « Abonnements du projet », owner only)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getSubscribers).mockResolvedValue(page());
    vi.mocked(api.getSubscriberMetrics).mockResolvedValue(METRICS);
    openDm.mockResolvedValue(null);
  });

  it('the roster table: associated column headers, sorted by contribution, one row per subscription', async () => {
    renderIt();
    expect(screen.getByRole('heading', { name: 'Abonnements du projet' })).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Abonnements du projet' });
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(['Personne', 'Palier', 'Depuis', '€ / mois', 'Message']);
    expect(within(table).getByRole('columnheader', { name: '€ / mois' })).toHaveAttribute('aria-sort', 'descending');
    expect(screen.getByText(/Trié par/)).toHaveTextContent('Trié par : contribution');
    // Both predicates, labelled: who renews, and whose access still runs.
    expect(screen.getByText(/personnes abonnées à Lames de Brume/).closest('.ep-parts')).toHaveTextContent('84 personnes abonnées à Lames de Brume 86 avec un accès en cours');
    expect(api.getSubscribers).toHaveBeenCalledWith('project', 'work-1', 'all');

    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveClass('ep-row-hover');
    expect(rows).toHaveLength(4);
    const sasha = within(rows[0]).getAllByRole('cell');
    expect(sasha[0]).toHaveTextContent('Sasha N.');
    expect(sasha[0]).toHaveTextContent('@sasha-ink');
    expect(sasha[1]).toHaveTextContent('Atelier');
    expect(sasha[2]).toHaveTextContent('14 mois');
    expect(sasha[3]).toHaveTextContent('25 €');
    expect(within(rows[1]).getAllByRole('cell')[2]).toHaveTextContent('2 h');
    expect(within(rows[1]).getAllByRole('cell')[0]).toHaveTextContent('Nouvel abonnement');
  });

  it('« À risque » rows carry a text label, never colour alone, and never the reason (minimisation); a hidden or deleted supporter is « Anonyme », not messageable', async () => {
    renderIt();
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[2]).getByText('À risque')).toBeInTheDocument();
    expect(rows[2]).toHaveClass('ep-roster-row--risk');
    expect(table).not.toHaveTextContent(/paiement échoué|annulation/);
    expect(within(rows[3]).getByText('À risque')).toBeInTheDocument();
    expect(rows[3]).toHaveTextContent('Anonyme');
    expect(within(rows[3]).queryByRole('button', { name: /Message/ })).not.toBeInTheDocument();
    expect(rows[0]).not.toHaveClass('ep-roster-row--risk');
  });

  it('« Message » opens a direct message to the supporter (MC-9)', async () => {
    const user = userEvent.setup();
    renderIt();
    await user.click(await screen.findByRole('button', { name: 'Message à Sasha N.' }));
    expect(openDm).toHaveBeenCalledWith('acc-sasha');
  });

  it('segment chips are a toggle group with their counts; choosing one refetches that segment', async () => {
    const user = userEvent.setup();
    renderIt();
    const group = await screen.findByRole('group', { name: 'Segments' });
    const chips = within(group).getAllByRole('button');
    expect(chips.map((c) => c.textContent)).toEqual(['Tous 87', 'Nouveaux 9', 'Mécènes 20', 'À risque 4']);
    expect(chips[0]).toHaveAttribute('aria-pressed', 'true');
    vi.mocked(api.getSubscribers).mockResolvedValueOnce(page({ items: [] }));
    await user.click(chips[3]);
    expect(chips[3]).toHaveAttribute('aria-pressed', 'true');
    expect(api.getSubscribers).toHaveBeenLastCalledWith('project', 'work-1', 'at_risk');
    expect(await screen.findByText('Aucun abonnement dans ce segment')).toBeInTheDocument();
  });

  it('per-tier distribution and retention over 30 days', async () => {
    renderIt();
    const card = await screen.findByRole('region', { name: 'Par palier' });
    const items = within(card).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Lecture 3 €');
    expect(items[0]).toHaveTextContent('41');
    expect(card).toHaveTextContent('Taux de rétention 96,6 % churn 3,4 % sur 30 jours');
  });

  it('retention not measurable yet: said so, never a made-up figure', async () => {
    vi.mocked(api.getSubscriberMetrics).mockResolvedValue({ ...METRICS, retentionRate: null, churnRate: null });
    renderIt();
    const card = await screen.findByRole('region', { name: 'Par palier' });
    expect(card).toHaveTextContent('Rétention mesurable après 30 jours d’abonnements');
  });

  it('no subscribers at all; loading; error with retry; « Voir plus » pages on', async () => {
    vi.mocked(api.getSubscribers).mockResolvedValueOnce(page({ counts: { all: 0, new: 0, patrons: 0, at_risk: 0 }, totals: { recurring: 0, withAccess: 0 }, items: [] }));
    const { unmount } = renderIt();
    expect(await screen.findByText("Aucun abonnement pour l'instant")).toBeInTheDocument();
    unmount();

    vi.mocked(api.getSubscribers).mockReturnValueOnce(new Promise(() => undefined));
    const loading = renderIt();
    expect(screen.getByRole('status', { name: 'Chargement des abonnements…' })).toBeInTheDocument();
    loading.unmount();

    vi.mocked(api.getSubscribers)
      .mockRejectedValueOnce({ statusCode: 403, message: 'Interdit' })
      .mockResolvedValueOnce(page({ nextCursor: '30' }))
      .mockResolvedValueOnce(page({ items: [row({ id: 'sub-31', supporter: { id: 'acc-lea', displayName: 'Léa B.', slug: 'leabd', avatar: null } })], nextCursor: null }));
    const user = userEvent.setup();
    renderIt();
    expect(await screen.findByText('Impossible de charger les abonnements.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    await user.click(await screen.findByRole('button', { name: 'Voir plus' }));
    expect(api.getSubscribers).toHaveBeenLastCalledWith('project', 'work-1', 'all', '30');
    await waitFor(() => expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(6));
    expect(screen.queryByRole('button', { name: 'Voir plus' })).not.toBeInTheDocument();
  });

  it('a profile scope names it as such', async () => {
    render(<SubscribersSection scope="profile" scopeId="acc-yuki" title="Yuki Moreau" />);
    expect(screen.getByRole('heading', { name: 'Abonnements à votre profil' })).toBeInTheDocument();
    expect((await screen.findByText(/personnes abonnées/)).closest('.ep-parts')).toHaveTextContent('84 personnes abonnées 86 avec un accès en cours');
  });
});
