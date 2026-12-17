import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ConversationItem, TalentDto, TalentsResponse } from '@encre-et-plume/shared';

vi.mock('../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/api')>()), getTalents: vi.fn(), getShortlist: vi.fn(), addToShortlist: vi.fn(), removeFromShortlist: vi.fn(), proposeContract: vi.fn(), createConversation: vi.fn(), sendMessage: vi.fn() }));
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
  vi.mocked(api.getShortlist).mockReset();
  vi.mocked(api.addToShortlist).mockReset();
  vi.mocked(api.removeFromShortlist).mockReset();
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

  it('Task 23 polish: the row actions share the staff lists\' one size rule (thin on a dense desktop), no inline size', async () => {
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    const propose = await screen.findByRole('button', { name: 'Proposer un contrat, Yuki Moreau' });
    const actions = propose.parentElement!;
    expect(actions).toHaveClass('ep-row-actions');
    for (const b of Array.from(actions.querySelectorAll('button'))) {
      expect(b.style.padding).toBe('');
      expect(b.style.fontSize).toBe('');
    }
    const css = readFileSync(`${__dirname}/../app/globals.css`, 'utf8');
    const rule = css.indexOf('.ep-row-actions > :is(button, a) { min-height: 28px; padding: 4px 10px; font-size: 12px; line-height: 1; }');
    expect(rule).toBeGreaterThan(-1);
    expect(css.lastIndexOf('@media (min-width: 1024px) and (pointer: fine)', rule)).toBeGreaterThan(css.indexOf('.ep-row-actions > :is(button, a) { font-size: 12px; padding: 8px 12px; }'));
  });

  it('Task 23 polish: no page eyebrow, the side panel names the space', async () => {
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    await screen.findByRole('link', { name: 'Yuki Moreau' });
    expect(screen.queryByText('Espace édition')).toBeNull();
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

describe('TalentRadarClient shortlist (PE-3)', () => {
  it('toggles optimistically with a pressed state and a label that changes', async () => {
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    vi.mocked(api.addToShortlist).mockResolvedValue({ shortlisted: true });
    vi.mocked(api.removeFromShortlist).mockResolvedValue(undefined);
    render(<TalentRadarClient />);
    const add = await screen.findByRole('button', { name: 'Ajouter à la shortlist' });
    expect(add).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(add);
    expect(api.addToShortlist).toHaveBeenCalledWith('t1');
    const remove = await screen.findByRole('button', { name: 'Retirer de la shortlist' });
    expect(remove).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(remove);
    expect(api.removeFromShortlist).toHaveBeenCalledWith('t1');
    expect(await screen.findByRole('button', { name: 'Ajouter à la shortlist' })).toBeInTheDocument();
  });

  it('starts pressed when the row is already shortlisted', async () => {
    vi.mocked(api.getTalents).mockResolvedValue(page([talent({ shortlisted: true })]));
    render(<TalentRadarClient />);
    expect(await screen.findByRole('button', { name: 'Retirer de la shortlist' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('disables the star while the request is in flight, then rolls back with a toast on failure', async () => {
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    let fail!: (e: unknown) => void;
    vi.mocked(api.addToShortlist).mockReturnValue(new Promise((_, rej) => { fail = rej; }));
    render(<TalentRadarClient />);
    await userEvent.click(await screen.findByRole('button', { name: 'Ajouter à la shortlist' }));
    expect(screen.getByRole('button', { name: 'Retirer de la shortlist' })).toBeDisabled();
    fail(new Error('boom'));
    expect(await screen.findByRole('alert')).toHaveTextContent("Impossible d'enregistrer dans la shortlist.");
    expect(screen.getByRole('button', { name: 'Ajouter à la shortlist' })).toBeEnabled();
  });

  it('the shortlist view reads the shortlist feed and has its own empty state', async () => {
    vi.mocked(api.getShortlist).mockResolvedValue(page([]));
    render(<TalentRadarClient view="shortlist" />);
    expect(await screen.findByText('Votre shortlist est vide.')).toBeInTheDocument();
    expect(api.getTalents).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Shortlist' })).toBeInTheDocument();
  });

  it('the shortlist view names the shortlist in its load error', async () => {
    vi.mocked(api.getShortlist).mockRejectedValue({ statusCode: 403, message: 'Interdit' });
    render(<TalentRadarClient view="shortlist" />);
    expect(await screen.findByText('Impossible de charger la shortlist.')).toBeInTheDocument();
    expect(screen.queryByText('Impossible de charger le radar.')).not.toBeInTheDocument();
  });
});

describe('TalentRadarClient contract (PE-4)', () => {
  it('« Proposer un contrat » on a row opens the contract modal for that talent, Annuler closes it', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    await user.click(await screen.findByRole('button', { name: 'Proposer un contrat, Yuki Moreau' }));
    expect(screen.getByRole('dialog', { name: 'Proposition de contrat, Yuki Moreau' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('the shortlist view offers it too', async () => {
    vi.mocked(api.getShortlist).mockResolvedValue(page([talent({ shortlisted: true })]));
    render(<TalentRadarClient view="shortlist" />);
    expect(await screen.findByRole('button', { name: 'Proposer un contrat, Yuki Moreau' })).toBeInTheDocument();
  });

  // Task 32 (owner 2026-12-17): « Contacter » just before « Proposer un contrat », the publisher contact flow for that talent.
  it('« Contacter » sits just before « Proposer un contrat » in the row actions, a compact secondary button', async () => {
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    const propose = await screen.findByRole('button', { name: 'Proposer un contrat, Yuki Moreau' });
    const contact = screen.getByRole('button', { name: 'Contacter, Yuki Moreau' });
    expect(contact.parentElement).toBe(propose.parentElement);
    expect(contact.nextElementSibling).toBe(propose);
    expect(contact).toHaveClass('ep-btn-compact', 'ep-btn-compact--secondary');
    expect(contact).toHaveTextContent('Contacter');
  });

  it('« Contacter » opens the contact flow addressed to that talent and writes one direct message', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    vi.mocked(api.createConversation).mockResolvedValue({ id: 'conv-1' } as ConversationItem);
    vi.mocked(api.sendMessage).mockResolvedValue({} as never);
    render(<TalentRadarClient />);
    await user.click(await screen.findByRole('button', { name: 'Contacter, Yuki Moreau' }));
    const dialog = screen.getByRole('dialog', { name: 'Contacter' });
    expect(within(dialog).getByText('Yuki Moreau')).toBeInTheDocument();
    expect(within(dialog).queryByRole('checkbox')).toBeNull(); // one person: no « écrire aux N membres »
    await user.type(within(dialog).getByLabelText('Message'), 'Bonjour');
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(api.createConversation).toHaveBeenCalledWith({ participantId: 't1' }));
    expect(api.sendMessage).toHaveBeenCalledWith('conv-1', expect.objectContaining({ body: expect.stringContaining('Bonjour') }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
