import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, ContractDto, ContractsResponse } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  getEditorContracts: vi.fn(),
  moveEditorContract: vi.fn(),
  getMyContracts: vi.fn(),
  moveMyContract: vi.fn(),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import * as api from '../lib/api';
import ContractsClient from '../components/contrats/ContractsClient';

const contract = (over: Partial<ContractDto> = {}): ContractDto => ({
  id: 'c1',
  houseName: 'Maison Kodama',
  editor: { id: 'ed', name: 'Kana Ito', slug: 'kana-ito', avatar: null },
  talent: { id: 'ta', name: 'Yuki Moreau', slug: 'yuki-moreau', avatar: null },
  terms: { scope: 'Les Marées, tomes 1 à 3', contractType: 'edition', amountCents: 300000, royaltyPct: 8.5, message: 'Votre trait nous parle.' },
  status: 'proposed',
  createdAt: '2026-12-01T10:00:00.000Z',
  signedAt: null,
  history: [{ status: 'proposed', at: '2026-12-01T10:00:00.000Z', side: 'editor' }],
  work: null,
  cosigners: [],
  ...over,
});
const page = (items: ContractDto[]): ContractsResponse => ({ items, total: items.length, page: 1, pageSize: 20 });
const me = { id: 'ta', displayName: 'Yuki Moreau', role: 'utilisateur' } as AccountSummary;
const renderTalent = (account: AccountSummary | null = me) =>
  render(
    <SessionContext.Provider value={{ account, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <ContractsClient side="talent" />
    </SessionContext.Provider>,
  );

beforeEach(() => vi.clearAllMocks());

describe('ContractsClient, editor side (PE-4)', () => {
  it('tracks each proposal: talent, terms, a text status badge and the who/when history', async () => {
    vi.mocked(api.getEditorContracts).mockResolvedValue(page([contract()]));
    render(<ContractsClient side="editor" />);
    const row = (await screen.findByRole('link', { name: 'Yuki Moreau' })).closest('li')!;
    expect(screen.getByRole('heading', { name: 'Contrats proposés' })).toBeInTheDocument();
    expect(within(row).getByText('Proposé')).toBeInTheDocument();
    expect(within(row).getByText("Contrat d'édition")).toBeInTheDocument();
    expect(within(row).getByText('Les Marées, tomes 1 à 3')).toBeInTheDocument();
    expect(within(row).getByText(/3\s000 €/)).toBeInTheDocument();
    expect(within(row).getByText('8,5 %')).toBeInTheDocument();
    const history = within(row).getByRole('list', { name: 'Historique' });
    expect(history).toHaveTextContent('Proposé le 1 déc. 2026 par Maison Kodama');
    expect(row.textContent ?? '').not.toMatch(/[—·]/);
  });

  it('offers only the editor moves: negotiation and a two-step withdraw, never « Signer »', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getEditorContracts).mockResolvedValue(page([contract()]));
    vi.mocked(api.moveEditorContract).mockResolvedValue(
      contract({ status: 'declined', history: [...contract().history, { status: 'declined', at: '2026-12-02T10:00:00.000Z', side: 'editor' }] }),
    );
    render(<ContractsClient side="editor" />);
    await screen.findByRole('link', { name: 'Yuki Moreau' });
    expect(screen.getByRole('button', { name: 'Passer en négociation' })).toBeInTheDocument();
    expect(screen.queryByText('Espace édition')).toBeNull(); // Task 23 polish: the side panel names the space
    // Task 23 polish: the moves sit in the staff lists' shared row-actions size rule, no inline size.
    expect(screen.getByRole('button', { name: 'Passer en négociation' }).parentElement).toHaveClass('ep-row-actions');
    expect(screen.getByRole('button', { name: 'Passer en négociation' }).style.padding).toBe('');
    expect(screen.queryByRole('button', { name: /Signer/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retirer la proposition' }));
    expect(api.moveEditorContract).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirmer le retrait' }));
    expect(api.moveEditorContract).toHaveBeenCalledWith('c1', 'declined');
    expect(await screen.findByText('Refusé')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Historique' })).toHaveTextContent('Retirée le 2 déc. 2026 par Maison Kodama');
    expect(screen.queryByRole('button', { name: 'Passer en négociation' })).not.toBeInTheDocument();
  });

  it('empty state', async () => {
    vi.mocked(api.getEditorContracts).mockResolvedValue(page([]));
    render(<ContractsClient side="editor" />);
    expect(await screen.findByText(/Aucune proposition pour l'instant/)).toBeInTheDocument();
  });

  it('terminal error offers a retry', async () => {
    vi.mocked(api.getEditorContracts).mockRejectedValueOnce({ statusCode: 403, message: 'Interdit' }).mockResolvedValue(page([contract()]));
    render(<ContractsClient side="editor" />);
    expect(await screen.findByText('Impossible de charger les contrats.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('link', { name: 'Yuki Moreau' })).toBeInTheDocument();
  });
});

describe('ContractsClient, talent side (PE-4)', () => {
  it('shows the house and the editor message, and lets the talent negotiate, sign or refuse a fresh proposal', async () => {
    vi.mocked(api.getMyContracts).mockResolvedValue(page([contract()]));
    renderTalent();
    const row = (await screen.findByText('Maison Kodama')).closest('li')!;
    expect(screen.getByRole('heading', { name: 'Mes contrats' })).toBeInTheDocument();
    expect(within(row).getByText('Votre trait nous parle.')).toBeInTheDocument();
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Négocier', 'Signer', 'Refuser']);
  });

  it('signs a fresh proposal directly, without negotiating first (owner 2026-12-15)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContracts).mockResolvedValue(page([contract()]));
    vi.mocked(api.moveMyContract).mockResolvedValue({
      ...contract(), status: 'signed', signedAt: '2026-12-03T10:00:00.000Z',
      history: [...contract().history, { status: 'signed', at: '2026-12-03T10:00:00.000Z', side: 'talent' }],
    });
    renderTalent();
    await user.click(await screen.findByRole('button', { name: 'Signer' }));
    await user.click(screen.getByRole('button', { name: 'Confirmer la signature' }));
    expect(api.moveMyContract).toHaveBeenCalledWith('c1', 'signed');
    expect(await screen.findByText('Signé')).toBeInTheDocument();
  });

  it('signs in negotiation through a confirmation step, then reads « Signé »', async () => {
    const user = userEvent.setup();
    const neg = contract({ status: 'negotiation', history: [...contract().history, { status: 'negotiation', at: '2026-12-02T10:00:00.000Z', side: 'talent' }] });
    vi.mocked(api.getMyContracts).mockResolvedValue(page([neg]));
    vi.mocked(api.moveMyContract).mockResolvedValue({
      ...neg, status: 'signed', signedAt: '2026-12-03T10:00:00.000Z',
      history: [...neg.history, { status: 'signed', at: '2026-12-03T10:00:00.000Z', side: 'talent' }],
    });
    renderTalent();
    expect(await screen.findByRole('list', { name: 'Historique' })).toHaveTextContent('En négociation le 2 déc. 2026 par Yuki Moreau');
    await user.click(screen.getByRole('button', { name: 'Signer' }));
    expect(api.moveMyContract).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirmer la signature' }));
    expect(api.moveMyContract).toHaveBeenCalledWith('c1', 'signed');
    expect(await screen.findByText('Signé')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refuser' })).not.toBeInTheDocument();
  });

  it('a refused move shows the server reason and keeps the row as it was', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContracts).mockResolvedValue(page([contract()]));
    vi.mocked(api.moveMyContract).mockRejectedValue({ statusCode: 409, message: 'La proposition vient de changer. Rechargez la page.' });
    renderTalent();
    await user.click(await screen.findByRole('button', { name: 'Négocier' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('La proposition vient de changer. Rechargez la page.');
    expect(screen.getByText('Proposé')).toBeInTheDocument();
  });

  it('asks a signed-out visitor to sign in, without calling the API', async () => {
    renderTalent(null);
    expect(screen.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/connexion?redirect=/contrats');
    expect(api.getMyContracts).not.toHaveBeenCalled();
  });
});

describe('ContractsClient, a proposal closed by the platform (CS-11)', () => {
  it('reads « Close », its history says why without naming anyone, and nothing can move it', async () => {
    vi.mocked(api.getEditorContracts).mockResolvedValue(page([contract({
      status: 'void',
      history: [
        { status: 'proposed', at: '2026-12-01T10:00:00.000Z', side: 'editor', actorId: 'ed' },
        { status: 'void', at: '2026-12-05T10:00:00.000Z', side: 'system', reason: 'account_erased' },
      ],
    })]));
    render(<ContractsClient side="editor" />);
    const row = (await screen.findByRole('link', { name: 'Yuki Moreau' })).closest('li')!;
    expect(within(row).getByText('Close')).toBeInTheDocument();
    const history = within(row).getByRole('list', { name: 'Historique' });
    expect(history).toHaveTextContent('Proposition close : compte supprimé, le 5 déc. 2026');
    expect(history.lastElementChild).not.toHaveTextContent('par'); // the platform's act: no person named
    expect(within(row).queryByRole('button')).toBeNull();
  });
});

describe('ContractsClient, a shared title (CS-11)', () => {
  const shared = (over: Partial<ContractDto> = {}) =>
    contract({
      status: 'negotiation',
      history: [
        { status: 'proposed', at: '2026-12-01T10:00:00.000Z', side: 'editor', actorId: 'ed' },
        { status: 'negotiation', at: '2026-12-02T10:00:00.000Z', side: 'talent', actorId: 'ta' },
      ],
      work: {
        id: 'w1', title: 'Les Marées', slug: 'les-marees',
        rights: { version: 2, ownershipModel: 'equal', soleOwnerName: null, clauses: { publication: true, promotion: true, concours: true, espace_editeurs: true }, complete: true },
      },
      cosigners: [
        { party: { id: 'ta', name: 'Yuki Moreau', slug: 'yuki-moreau', avatar: null }, signedAt: '2026-12-03T10:00:00.000Z' },
        { party: { id: 'co', name: 'Mira Ito', slug: 'mira-ito', avatar: null }, signedAt: null },
      ],
      ...over,
    });
  const mira = { id: 'co', displayName: 'Mira Ito', role: 'utilisateur' } as AccountSummary;

  it('shows the bound title, its rights base and every co-author signature', async () => {
    vi.mocked(api.getEditorContracts).mockResolvedValue(page([shared()]));
    render(<ContractsClient side="editor" />);
    const row = (await screen.findByRole('link', { name: 'Les Marées' })).closest('li')!;
    expect(screen.getByRole('link', { name: 'Les Marées' })).toHaveAttribute('href', '/oeuvre/les-marees');
    expect(row).toHaveTextContent('Copropriété à parts égales, accord complet (version 2)');
    const signatures = within(row).getByRole('list', { name: 'Signatures' });
    expect(signatures).toHaveTextContent('Yuki Moreau : signé le 3 déc. 2026');
    expect(signatures).toHaveTextContent('Mira Ito : signature en attente');
    expect(row.textContent ?? '').not.toMatch(/[✓✔✅✕✖❌✗—·]/);
  });

  it('a co-author signs or refuses but never negotiates; the history names who moved it', async () => {
    vi.mocked(api.getMyContracts).mockResolvedValue(page([shared({ status: 'proposed', history: [shared().history[0]!] })]));
    renderTalent(mira);
    await screen.findByRole('link', { name: 'Les Marées' });
    expect(screen.queryByRole('button', { name: 'Négocier' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Refuser' })).toBeInTheDocument();
  });

  it('a former co-author signs too, told apart; once every remaining signature is in, « Signer » completes it', async () => {
    const lea = { party: { id: 'lea', name: 'Léa Martin', slug: null, avatar: null }, signedAt: null, former: true };
    vi.mocked(api.getMyContracts).mockResolvedValue(page([shared({ cosigners: [...shared().cosigners, lea] })]));
    const { unmount } = renderTalent({ id: 'lea', displayName: 'Léa Martin', role: 'utilisateur' } as AccountSummary);
    expect(await screen.findByRole('list', { name: 'Signatures' })).toHaveTextContent('Léa Martin (a quitté le groupe) : signature en attente');
    expect(screen.getByRole('button', { name: 'Signer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Négocier' })).toBeNull();
    unmount();
    const signed = (x: ContractDto['cosigners'][number]) => ({ ...x, signedAt: '2026-12-04T10:00:00.000Z' });
    vi.mocked(api.getMyContracts).mockResolvedValue(page([shared({ cosigners: shared().cosigners.map(signed) })]));
    renderTalent(me);
    await screen.findByRole('link', { name: 'Les Marées' });
    expect(screen.getByRole('button', { name: 'Signer' })).toBeInTheDocument();
  });

  it('CS-11 (owner 2026-12-15): an erased co-author part reads as held by a deleted account, and holds nothing up', async () => {
    const gone = { party: { id: 'gone', name: 'Utilisateur supprimé', slug: null, avatar: null }, signedAt: null, erased: true };
    const signed = (x: ContractDto['cosigners'][number]) => ({ ...x, signedAt: '2026-12-04T10:00:00.000Z' });
    vi.mocked(api.getMyContracts).mockResolvedValue(page([shared({ cosigners: [...shared().cosigners.map(signed), gone] })]));
    renderTalent(me);
    const signatures = await screen.findByRole('list', { name: 'Signatures' });
    expect(signatures).toHaveTextContent('Utilisateur supprimé : part détenue par un compte supprimé');
    // Every live rights-holder signed: « Signer » completes it, the deleted account is not waited for.
    expect(screen.getByRole('button', { name: 'Signer' })).toBeInTheDocument();
  });

  it('once the viewer signed, it waits for the others: no second « Signer »', async () => {
    vi.mocked(api.getMyContracts).mockResolvedValue(page([shared()]));
    renderTalent(me);
    await screen.findByRole('link', { name: 'Les Marées' });
    expect(screen.queryByRole('button', { name: 'Signer' })).toBeNull();
    expect(screen.getByText('Vous avez signé : en attente des autres titulaires des droits.')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Historique' })).getByText(/En négociation le 2 déc. 2026 par Yuki Moreau/)).toBeInTheDocument();
  });

  it('signed straight from « Proposé », it waits for the others the same way', async () => {
    vi.mocked(api.getMyContracts).mockResolvedValue(page([shared({ status: 'proposed', history: [shared().history[0]!] })]));
    renderTalent(me);
    await screen.findByRole('link', { name: 'Les Marées' });
    expect(screen.queryByRole('button', { name: 'Signer' })).toBeNull();
    expect(screen.getByText('Vous avez signé : en attente des autres titulaires des droits.')).toBeInTheDocument();
  });
});
