import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ConversationItem, TalentDto, TalentsResponse } from '@encre-et-plume/shared';

vi.mock('../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/api')>()), getTalents: vi.fn(), getShortlist: vi.fn(), getEditorialLine: vi.fn(), setEditorialLine: vi.fn(), addToShortlist: vi.fn(), removeFromShortlist: vi.fn(), proposeContract: vi.fn(), createConversation: vi.fn(), sendMessage: vi.fn() }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import * as api from '../lib/api';
import TalentRadarClient from '../components/espace-editeur/TalentRadarClient';
import { SessionContext } from '../lib/session';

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
  vi.mocked(api.getEditorialLine).mockReset().mockResolvedValue({ tags: ['Seinen'], profileTags: [] });
  vi.mocked(api.setEditorialLine).mockReset();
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

  it('Task 33: the « ligne éditoriale » metric explains itself with the shared InfoTip', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    await user.hover(await screen.findByRole('button', { name: 'Comment se calcule la ligne éditoriale' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      'Part des genres et étiquettes de votre ligne éditoriale que couvrent les œuvres publiées et le profil de cette personne.',
    );
  });

  it('Task 33: with no editorial line the cell reads « À définir », which opens the editor', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getEditorialLine).mockResolvedValue({ tags: [], profileTags: [] });
    vi.mocked(api.getTalents).mockResolvedValue(page([talent({ editorialCompatibility: null })]));
    render(<TalentRadarClient />);
    const row = (await screen.findByRole('link', { name: 'Yuki Moreau' })).closest('li')!;
    expect(within(row).getByText('ligne éditoriale')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'À définir' }));
    expect(screen.getByRole('combobox', { name: 'Ajouter un genre ou une étiquette' })).toHaveFocus();
  });

  it('T33 #1: when the editorial line cannot be read, « À définir » still opens the editor, with an error line', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getEditorialLine).mockRejectedValue({ statusCode: 403, message: 'Interdit' }); // terminal
    vi.mocked(api.setEditorialLine).mockResolvedValue({ tags: ['Seinen'], profileTags: [] });
    vi.mocked(api.getTalents).mockResolvedValue(page([talent({ editorialCompatibility: null })]));
    render(<TalentRadarClient />);
    const row = (await screen.findByRole('link', { name: 'Yuki Moreau' })).closest('li')!;
    expect(screen.queryByRole('region', { name: 'Votre ligne éditoriale' })).toBeNull();
    await user.click(within(row).getByRole('button', { name: 'À définir' }));
    expect(screen.getByText('Impossible de charger votre ligne éditoriale.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Ajouter un genre ou une étiquette' })).toHaveFocus();
    await user.type(screen.getByRole('combobox', { name: 'Ajouter un genre ou une étiquette' }), 'Seinen{Enter}');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(api.setEditorialLine).toHaveBeenCalledWith(['Seinen']);
    await waitFor(() => expect(screen.queryByText('Impossible de charger votre ligne éditoriale.')).toBeNull());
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

describe('TalentRadarClient editorial line (Task 33)', () => {
  const band = async () => screen.findByRole('region', { name: 'Votre ligne éditoriale' });

  it('the band shows the chosen genres and tags as chips', async () => {
    vi.mocked(api.getEditorialLine).mockResolvedValue({ tags: ['Seinen', 'Josei'], profileTags: ['Action'] });
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    const b = await band();
    expect(await within(b).findByText('Seinen')).toBeInTheDocument();
    expect(within(b).getByText('Josei')).toBeInTheDocument();
    expect(within(b).queryByText('Action')).not.toBeInTheDocument();
    expect(within(b).queryByRole('button', { name: 'Retirer Seinen' })).not.toBeInTheDocument(); // read mode
    expect(within(b).queryByText('Repris de vos étiquettes de profil, à ajuster.')).not.toBeInTheDocument();
  });

  it('the editor saves the new line, then the list refetches', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getEditorialLine).mockResolvedValue({ tags: ['Seinen', 'Josei'], profileTags: [] });
    vi.mocked(api.setEditorialLine).mockResolvedValue({ tags: ['Seinen', 'Shōnen'], profileTags: [] });
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    const b = await band();
    await user.click(await within(b).findByRole('button', { name: 'Modifier' }));
    await user.click(within(b).getByRole('button', { name: 'Retirer Josei' }));
    await user.type(within(b).getByRole('combobox', { name: 'Ajouter un genre ou une étiquette' }), 'Shonen{Enter}');
    const fetches = vi.mocked(api.getTalents).mock.calls.length;
    await user.click(within(b).getByRole('button', { name: 'Enregistrer' }));
    expect(api.setEditorialLine).toHaveBeenCalledWith(['Seinen', 'Shōnen']);
    await waitFor(() => expect(vi.mocked(api.getTalents).mock.calls.length).toBe(fetches + 1));
    expect(within(b).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(b).getByText('Shōnen')).toBeInTheDocument();
  });

  it('Annuler drops the draft', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    const b = await band();
    await user.click(await within(b).findByRole('button', { name: 'Modifier' }));
    await user.click(within(b).getByRole('button', { name: 'Retirer Seinen' }));
    await user.click(within(b).getByRole('button', { name: 'Annuler' }));
    expect(within(b).getByText('Seinen')).toBeInTheDocument();
    expect(api.setEditorialLine).not.toHaveBeenCalled();
  });

  it('a failed save keeps the editor open with an error', async () => {
    const user = userEvent.setup();
    vi.mocked(api.setEditorialLine).mockRejectedValue({ statusCode: 400, message: 'x' });
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    const b = await band();
    await user.click(await within(b).findByRole('button', { name: 'Modifier' }));
    await user.click(within(b).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(b).findByRole('alert')).toHaveTextContent("Impossible d'enregistrer votre ligne éditoriale.");
    expect(within(b).getByRole('combobox')).toBeInTheDocument();
  });

  it('while the line is empty it is prefilled from the profile tags, with a note', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getEditorialLine).mockResolvedValue({ tags: [], profileTags: ['Seinen', 'Action'] });
    vi.mocked(api.setEditorialLine).mockResolvedValue({ tags: ['Seinen', 'Action'], profileTags: ['Seinen', 'Action'] });
    vi.mocked(api.getTalents).mockResolvedValue(page([talent()]));
    render(<TalentRadarClient />);
    const b = await band();
    expect(await within(b).findByText('Repris de vos étiquettes de profil, à ajuster.')).toBeInTheDocument();
    await user.click(within(b).getByRole('button', { name: 'Modifier' }));
    expect(within(b).getByRole('button', { name: 'Retirer Seinen' })).toBeInTheDocument();
    expect(within(b).getByRole('button', { name: 'Retirer Action' })).toBeInTheDocument();
    expect(within(b).getByText('Repris de vos étiquettes de profil, à ajuster.')).toBeInTheDocument();
    await user.click(within(b).getByRole('button', { name: 'Enregistrer' }));
    expect(api.setEditorialLine).toHaveBeenCalledWith(['Seinen', 'Action']);
    await waitFor(() => expect(within(b).queryByText('Repris de vos étiquettes de profil, à ajuster.')).not.toBeInTheDocument());
  });

  it('empty state when neither a line nor profile tags exist, with the same « Modifier »', async () => {
    vi.mocked(api.getEditorialLine).mockResolvedValue({ tags: [], profileTags: [] });
    vi.mocked(api.getTalents).mockResolvedValue(page([talent({ editorialCompatibility: null })]));
    render(<TalentRadarClient />);
    const b = await band();
    expect(await within(b).findByText('Définissez votre ligne éditoriale pour voir la compatibilité des talents.')).toBeInTheDocument();
    expect(within(b).getByRole('button', { name: 'Modifier' })).toBeInTheDocument();
  });

  it('the shortlist view has no band; its « À définir » leads to the radar', async () => {
    vi.mocked(api.getShortlist).mockResolvedValue(page([talent({ editorialCompatibility: null, shortlisted: true })]));
    render(<TalentRadarClient view="shortlist" />);
    expect(await screen.findByRole('link', { name: 'À définir' })).toHaveAttribute('href', '/espace-editeur/talents');
    expect(screen.queryByRole('region', { name: 'Votre ligne éditoriale' })).not.toBeInTheDocument();
    expect(api.getEditorialLine).not.toHaveBeenCalled();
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

// « Voir en tant que » (Task 25 lock, final review B-I1): the session carries `viewAs`, every write control is locked.
const VIEW_AS = { id: 'v1', role: 'editor', verified: true, viewAs: { by: 'Awa Admin', until: '2099-01-01T00:00:00.000Z' } } as never;
const viewingAs = (ui: React.ReactElement) =>
  render(<SessionContext.Provider value={{ account: VIEW_AS, loading: false, refresh: vi.fn(), logout: vi.fn() }}>{ui}</SessionContext.Provider>);
const locked = (el: HTMLElement) => {
  expect(el).toBeDisabled();
  expect(el).toHaveAttribute('title', 'Lecture seule');
};

describe('TalentRadarClient in « Voir en tant que »', () => {
  it('locks Shortlist, Contacter, Proposer un contrat, « À définir » and the editorial line « Modifier »; the star never flips', async () => {
    vi.mocked(api.getTalents).mockResolvedValue(page([talent({ editorialCompatibility: null })]));
    viewingAs(<TalentRadarClient />);
    const star = await screen.findByRole('button', { name: 'Ajouter à la shortlist' });
    locked(star);
    locked(screen.getByRole('button', { name: 'Contacter, Yuki Moreau' }));
    locked(screen.getByRole('button', { name: 'Proposer un contrat, Yuki Moreau' }));
    locked(screen.getByRole('button', { name: 'À définir' }));
    locked(await screen.findByRole('button', { name: 'Modifier' }));
    star.click(); // a disabled button ignores it, and the toggle itself refuses in the mode
    expect(api.addToShortlist).not.toHaveBeenCalled();
    expect(star).toHaveAttribute('aria-pressed', 'false');
  });

  it('the contact modal\'s « Envoyer » is locked too', async () => {
    const { default: EditorContactModal } = await import('../components/espace-editeur/EditorContactModal');
    viewingAs(<EditorContactModal members={[{ id: 't1', name: 'Yuki Moreau', slug: 'yuki-moreau', role: 'dessinateur', city: null, avatar: null }] as never} onClose={vi.fn()} />);
    locked(screen.getByRole('button', { name: 'Envoyer' }));
  });
});
