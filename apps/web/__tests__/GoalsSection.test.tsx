import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FundingGoalDto, FundingGoalsResponse } from '@encre-et-plume/shared';

vi.mock('../lib/api', () => ({
  getFundingGoals: vi.fn(),
  createFundingGoal: vi.fn(),
  updateFundingGoal: vi.fn(),
  deleteFundingGoal: vi.fn(),
}));

import * as api from '../lib/api';
import GoalsSection from '../components/soutien/GoalsSection';

const goal = (id: string, title: string, currentCents: number, targetCents: number): FundingGoalDto => ({
  id,
  title,
  description: `Pourquoi ${title}`,
  currentCents,
  targetCents,
  pct: Math.min(100, Math.round((currentCents / targetCents) * 100)),
});
const res = (goals: FundingGoalDto[], canEdit = false): FundingGoalsResponse => ({ scope: 'project', scopeId: 'work-1', canEdit, goals });

describe('GoalsSection (MR-2 « Objectifs de financement »)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('read view: title, description, percentage, « 180 € / 300 € par mois », an accessible progress bar, no owner controls', async () => {
    vi.mocked(api.getFundingGoals).mockResolvedValue(res([goal('g1', 'Impression', 18000, 30000)]));
    render(<GoalsSection scope="project" scopeId="work-1" />);
    expect(await screen.findByText('Impression')).toBeInTheDocument();
    expect(api.getFundingGoals).toHaveBeenCalledWith('project', 'work-1');
    expect(screen.getByText('Pourquoi Impression')).toBeInTheDocument();
    expect(screen.getByText('60%')).toBeInTheDocument();
    expect(screen.getByText('180 € / 300 € par mois')).toBeInTheDocument();
    const bar = screen.getByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '60');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
    expect(screen.queryByText('Objectif atteint')).not.toBeInTheDocument();
    expect(screen.queryByText('Ajouter un objectif')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Modifier/ })).not.toBeInTheDocument();
  });

  it('a reached goal shows the completed state', async () => {
    vi.mocked(api.getFundingGoals).mockResolvedValue(res([goal('g1', 'Bonus', 5000, 2500)]));
    render(<GoalsSection scope="project" scopeId="work-1" />);
    expect(await screen.findByText('Objectif atteint')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
  });

  it('nothing for the public when there is no goal; « Aucun objectif défini » for the owner', async () => {
    vi.mocked(api.getFundingGoals).mockResolvedValue(res([]));
    const { container } = render(<GoalsSection scope="project" scopeId="work-1" />);
    await waitFor(() => expect(api.getFundingGoals).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    vi.mocked(api.getFundingGoals).mockResolvedValue(res([], true));
    render(<GoalsSection scope="profile" scopeId="acc-1" />);
    expect(await screen.findByText('Aucun objectif défini')).toBeInTheDocument();
  });

  it('shows an error when the goals cannot be loaded', async () => {
    vi.mocked(api.getFundingGoals).mockRejectedValue(new Error('x'));
    render(<GoalsSection scope="project" scopeId="work-1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de charger les objectifs.');
  });

  it('owner adds a goal: title required, target > 0, then saves in cents', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getFundingGoals).mockResolvedValue(res([], true));
    vi.mocked(api.createFundingGoal).mockResolvedValue(res([goal('g9', 'Traduction', 0, 40000)], true));
    render(<GoalsSection scope="project" scopeId="work-1" />);
    await user.click(await screen.findByRole('button', { name: /Ajouter un objectif/ }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent("L'objectif doit avoir un titre.");
    await user.type(within(dialog).getByLabelText('Titre'), 'Traduction');
    await user.type(within(dialog).getByLabelText(/Montant mensuel/), '0');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent("supérieur à 0 €");
    expect(api.createFundingGoal).not.toHaveBeenCalled();
    await user.clear(within(dialog).getByLabelText(/Montant mensuel/));
    await user.type(within(dialog).getByLabelText(/Montant mensuel/), '400');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(api.createFundingGoal).toHaveBeenCalledWith({ scope: 'project', scopeId: 'work-1', title: 'Traduction', description: '', targetCents: 40000 });
    expect(await screen.findByText('400 € par mois', { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('owner edits a goal (« Modifier ») and deletes one in two steps (« ✕ »)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getFundingGoals).mockResolvedValue(res([goal('g1', 'Impression', 18000, 30000)], true));
    vi.mocked(api.updateFundingGoal).mockResolvedValue(res([goal('g1', 'Tirage', 18000, 60000)], true));
    vi.mocked(api.deleteFundingGoal).mockResolvedValue(res([], true));
    render(<GoalsSection scope="project" scopeId="work-1" />);
    await user.click(await screen.findByRole('button', { name: "Modifier l'objectif Impression" }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByLabelText('Titre')).toHaveValue('Impression');
    expect(within(dialog).getByLabelText(/Montant mensuel/)).toHaveValue('300');
    await user.clear(within(dialog).getByLabelText('Titre'));
    await user.type(within(dialog).getByLabelText('Titre'), 'Tirage');
    await user.clear(within(dialog).getByLabelText(/Montant mensuel/));
    await user.type(within(dialog).getByLabelText(/Montant mensuel/), '600');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(api.updateFundingGoal).toHaveBeenCalledWith('g1', { title: 'Tirage', description: 'Pourquoi Impression', targetCents: 60000 });
    await screen.findByText('Tirage');

    await user.click(screen.getByRole('button', { name: "Supprimer l'objectif Tirage" }));
    expect(api.deleteFundingGoal).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: "Supprimer l'objectif" }));
    expect(api.deleteFundingGoal).toHaveBeenCalledWith('g1');
    expect(await screen.findByText('Aucun objectif défini')).toBeInTheDocument();
  });
  it('the owner moves a goal up or down (« Monter » / « Descendre »), the first has no up, the last no down', async () => {
    const goals = [goal('g1', 'Impression', 0, 30000), goal('g2', 'Salon', 0, 20000), goal('g3', 'Traduction', 0, 10000)];
    vi.mocked(api.getFundingGoals).mockResolvedValue(res(goals, true));
    vi.mocked(api.updateFundingGoal).mockResolvedValue(res([goals[1]!, goals[0]!, goals[2]!], true));
    const user = userEvent.setup();
    render(<GoalsSection scope="project" scopeId="work-1" />);
    await screen.findByText('Impression');
    expect(screen.queryByRole('button', { name: "Monter l'objectif Impression" })).toBeNull();
    expect(screen.queryByRole('button', { name: "Descendre l'objectif Traduction" })).toBeNull();
    await user.click(screen.getByRole('button', { name: "Monter l'objectif Salon" }));
    expect(api.updateFundingGoal).toHaveBeenCalledWith('g2', { order: 0 });
    await waitFor(() => expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Salon', 'Impression', 'Traduction']));
    await user.click(screen.getByRole('button', { name: "Descendre l'objectif Salon" }));
    expect(api.updateFundingGoal).toHaveBeenLastCalledWith('g2', { order: 1 });
  });
});
