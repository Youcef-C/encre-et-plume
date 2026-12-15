import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, GroupMemberDto, GroupMembersResponse, GroupProposalDto, SplitHistoryResponse } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

// Studio 5D « Ce que chacun peut » (/projet/[slug]/groupe) — the rights matrix + the members × part table.
const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('../components/studio/StudioProject', () => ({ useStudioProject: () => ({ slug: 'lames-de-brume' }) }));
vi.mock('../lib/api', () => ({
  getGroupMembers: vi.fn(),
  updateGroupMember: vi.fn(),
  updateRevenueSplit: vi.fn(),
  answerGroupProposal: vi.fn(),
  withdrawGroupProposal: vi.fn(),
  getSplitHistory: vi.fn(),
  getRights: vi.fn(() => new Promise(() => {})), // CS-11 section: its own spec (DroitsLicence.test.tsx)
}));

import * as api from '../lib/api';
import GroupePermissionsClient from '../components/projet/GroupePermissionsClient';

const account = { id: 'acc-me', displayName: 'Moi' } as AccountSummary;

const owner: GroupMemberDto = {
  id: 'wc-owner',
  accountId: 'acc-me',
  name: 'Moi',
  slug: 'moi',
  avatar: null,
  creatorRole: 'scenariste',
  isOwner: true,
  groupRole: 'leader',
  permissions: ['ecriture', 'corrections'],
  effectivePermissions: ['ecriture', 'corrections', 'fusion'],
  sharePct: 60,
};
const yuki: GroupMemberDto = {
  id: 'wc-yuki',
  accountId: 'acc-yuki',
  name: 'Yuki Moreau',
  slug: 'yuki',
  avatar: null,
  creatorRole: 'dessinateur',
  isOwner: false,
  groupRole: 'member',
  permissions: ['ecriture', 'corrections'],
  effectivePermissions: ['ecriture', 'corrections'],
  sharePct: 40,
};
const group = (over: Partial<GroupMembersResponse> = {}): GroupMembersResponse => ({
  projectId: 'proj-1',
  projectTitle: 'Lames de brume',
  members: [owner, yuki],
  pending: [],
  activity: [],
  proposals: [],
  viewer: { memberId: 'wc-owner', groupRole: 'leader', canManage: true, isLeader: true },
  splitTotal: 100,
  ...over,
});

function renderPage(acc: AccountSummary = account) {
  return render(
    <SessionContext.Provider value={{ account: acc, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <GroupePermissionsClient />
    </SessionContext.Provider>,
  );
}

const emptyHistory: SplitHistoryResponse = { items: [], nextBefore: null };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getGroupMembers).mockResolvedValue(group());
  vi.mocked(api.getSplitHistory).mockResolvedValue(emptyHistory);
});

const inFiveDays = new Date(Date.now() + 5 * 86_400_000 + 3_600_000).toISOString();
const pendingSplit = (o: Partial<GroupProposalDto> = {}): GroupProposalDto => ({
  id: 'prop-1',
  kind: 'split',
  proposerName: 'Moi',
  createdAt: new Date().toISOString(),
  expiresAt: inFiveDays,
  subjectName: null,
  toGroupRole: null,
  changes: [
    { name: 'Moi', from: 60, to: 70 },
    { name: 'Yuki Moreau', from: 40, to: 30 },
  ],
  needed: 1,
  accepted: 0,
  awaiting: ['Yuki Moreau'],
  viewerAnswer: null,
  viewerCanAnswer: false,
  viewerIsProposer: false,
  ...o,
});

describe('5D — rights matrix', () => {
  it('renders the redesign header, the five role columns and the four right groups', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Ce que chacun peut' })).toBeInTheDocument();
    expect(screen.getByText('Groupe › Rôles & droits')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '‹ Retour au groupe' })).toHaveAttribute('href', '/projet/lames-de-brume?tab=groupe');
    const table = screen.getByRole('table', { name: 'Droits par rôle' });
    const heads = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(heads).toEqual(['Droit', 'Fondation', 'Scénario', 'Dessin', 'Lettrage', 'Lecture seule']);
    for (const g of ['Écrire', 'Dessiner', 'Relayer', 'Administrer']) expect(within(table).getByText(g)).toBeInTheDocument();
  });

  it('shows the rights the server enforces: Écriture for the crafts, leadership-only admin', async () => {
    renderPage();
    const row = (label: string) => screen.getByText(label).closest('[role="row"]') as HTMLElement;
    await screen.findByRole('table');
    const cells = (label: string) => within(row(label)).getAllByRole('cell').map((c) => c.getAttribute('aria-label'));
    expect(cells('Modifier le scénario du chapitre')).toEqual([
      'Fondation : Autorisé',
      'Scénario : Autorisé',
      'Dessin : Autorisé',
      'Lettrage : Autorisé',
      'Lecture seule : Interdit',
    ]);
    expect(cells('Valider une planche')[0]).toBe('Fondation : Sous condition');
    expect(cells('Inviter ou retirer un membre').slice(1).every((c) => c?.endsWith('Interdit'))).toBe(true);
    // The fiche's leadership-only parts: visibility and the « Demandes de collaboration » toggle (MC-3).
    expect(screen.getByText('Visibilité et demandes de collaboration : direction du groupe seulement')).toBeInTheDocument();
    // No row for a right the server does not gate.
    expect(screen.queryByText('Poser les bulles')).toBeNull();
    expect(screen.queryByText('Publier un chapitre')).toBeNull();
  });

  it('draws the cells as squares — never a check/cross character (emoji rule)', async () => {
    const { container } = renderPage();
    await screen.findByRole('table');
    expect(container.textContent ?? '').not.toMatch(/[✓✔✅✕✖❌✗]/);
    expect(container.querySelectorAll('[data-cell="A"]').length).toBeGreaterThan(0);
  });

  it('omits the revenue card (no data source here) and the pending card when nothing waits', async () => {
    renderPage();
    await screen.findByRole('table');
    expect(screen.queryByText('Revenus du projet')).toBeNull();
    expect(screen.queryByText('Modification en attente')).toBeNull();
    expect(await screen.findByText('Historique des parts')).toBeInTheDocument();
  });
});

describe('5D — members × part', () => {
  it('lists every member with their share and the 100 % total', async () => {
    renderPage();
    const parts = await screen.findByRole('region', { name: 'Partage des revenus' });
    expect(within(parts).getByText('Yuki Moreau')).toBeInTheDocument();
    expect(within(parts).getByText('Fondation ＋ scénario')).toBeInTheDocument();
    expect(within(parts).getByText('Réparti')).toBeInTheDocument();
    expect(within(parts).getByText('100 %')).toBeInTheDocument();
  });

  it('« Modifier » opens the editor; Enregistrer stays off until the split changes and totals 100', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Modifier votre part' }));
    const save = screen.getByRole('button', { name: 'Enregistrer' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Votre part exacte'), { target: { value: '50' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Le total des parts doit faire 100 %.');
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Part exacte de Yuki Moreau'), { target: { value: '50' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(save).toBeEnabled();
  });

  it('saves the whole share set through PATCH /projects/:slug/revenue-split', async () => {
    vi.mocked(api.updateRevenueSplit).mockResolvedValue(group({ members: [{ ...owner, sharePct: 50 }, { ...yuki, sharePct: 50 }] }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Modifier votre part' }));
    fireEvent.change(screen.getByLabelText('Votre part exacte'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('Part exacte de Yuki Moreau'), { target: { value: '50' } });
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(api.updateRevenueSplit).toHaveBeenCalledWith('lames-de-brume', {
      shares: [
        { memberId: 'wc-owner', pct: 50 },
        { memberId: 'wc-yuki', pct: 50 },
      ],
    });
    expect(await screen.findByText('Réparti')).toBeInTheDocument(); // back to read mode
  });

  it('taking from another member’s share sends a proposal: the split in force stays, it waits in « Modification en attente »', async () => {
    vi.mocked(api.updateRevenueSplit).mockResolvedValue(group({ proposals: [pendingSplit()] }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Modifier la part de Yuki Moreau' }));
    fireEvent.change(screen.getByLabelText('Votre part exacte'), { target: { value: '70' } });
    fireEvent.change(screen.getByLabelText('Part exacte de Yuki Moreau'), { target: { value: '30' } });
    expect(screen.getByText('Réduire la part de Yuki Moreau demande son accord : la modification attendra sa réponse.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(api.updateRevenueSplit).toHaveBeenCalled();
    expect(await screen.findByText('Proposition envoyée : elle s’appliquera quand les personnes concernées l’auront acceptée.')).toBeInTheDocument();
    const pending = screen.getByRole('region', { name: 'Modification en attente' });
    expect(within(pending).getByText('Yuki Moreau')).toBeInTheDocument();
    expect(within(pending).queryByRole('button', { name: 'Approuver' })).toBeNull(); // the proposer is not asked
  });

  it('surfaces the server’s French message when the save is rejected', async () => {
    vi.mocked(api.updateRevenueSplit).mockRejectedValue({ message: 'Chaque membre du groupe doit avoir une part.' });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Modifier votre part' }));
    fireEvent.change(screen.getByLabelText('Votre part exacte'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('Part exacte de Yuki Moreau'), { target: { value: '50' } });
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Chaque membre du groupe doit avoir une part.');
  });

  it('a plain member reads the split without any edit control', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(
      group({ viewer: { memberId: 'wc-yuki', groupRole: 'member', canManage: false, isLeader: false } }),
    );
    renderPage({ ...account, id: 'acc-yuki' } as AccountSummary);
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: /^Modifier/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
  });
});

// Owner decision 2026-12-15 (Q2): the group's managers grant or revoke « Fusion » per member; leadership always holds it.
describe('5D — the « Fusion » right', () => {
  const lea: GroupMemberDto = { ...yuki, id: 'wc-lea', accountId: 'acc-lea', name: 'Léa Bonnet', slug: 'lea', sharePct: 0, permissions: ['ecriture', 'fusion'], effectivePermissions: ['ecriture', 'fusion'] };
  const co: GroupMemberDto = { ...yuki, id: 'wc-co', accountId: 'acc-co', name: 'Inès Roche', slug: 'ines', groupRole: 'coleader', sharePct: 0, effectivePermissions: ['ecriture', 'corrections', 'fusion'] };
  const card = async () => screen.findByRole('region', { name: 'Droit « Fusion »' });

  it('a leader grants it to a member: the toggle sends the member’s rights with « Fusion »', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ members: [owner, yuki, lea, co] }));
    vi.mocked(api.updateGroupMember).mockResolvedValue(group({ members: [owner, { ...yuki, permissions: ['ecriture', 'corrections', 'fusion'], effectivePermissions: ['ecriture', 'corrections', 'fusion'] }, lea, co] }));
    renderPage();
    const box = within(await card()).getByRole('checkbox', { name: 'Fusion pour Yuki Moreau' });
    expect(box).not.toBeChecked();
    expect(box).toBeEnabled();
    await userEvent.click(box);
    expect(api.updateGroupMember).toHaveBeenCalledWith('wc-yuki', { permissions: ['ecriture', 'corrections', 'fusion'] });
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Droit « Fusion »' })).getByRole('checkbox', { name: 'Fusion pour Yuki Moreau' })).toBeChecked());
  });

  it('a leader revokes it', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ members: [owner, yuki, lea, co] }));
    vi.mocked(api.updateGroupMember).mockResolvedValue(group({ members: [owner, yuki, { ...lea, permissions: ['ecriture'], effectivePermissions: ['ecriture'] }, co] }));
    renderPage();
    await userEvent.click(within(await card()).getByRole('checkbox', { name: 'Fusion pour Léa Bonnet' }));
    expect(api.updateGroupMember).toHaveBeenCalledWith('wc-lea', { permissions: ['ecriture'] });
  });

  it('leadership always holds it: checked and locked, said in text', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ members: [owner, yuki, lea, co] }));
    renderPage();
    const c = within(await card());
    for (const name of ['Moi', 'Inès Roche']) {
      const box = c.getByRole('checkbox', { name: `Fusion pour ${name}` });
      expect(box).toBeChecked();
      expect(box).toBeDisabled();
    }
    expect(c.getAllByText('toujours')).toHaveLength(2);
  });

  it('a co-leader toggles it too (fix round 1 ruling), never on their own row', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(
      group({ members: [owner, yuki, lea, co], viewer: { memberId: 'wc-co', groupRole: 'coleader', canManage: true, isLeader: false } }),
    );
    renderPage({ ...account, id: 'acc-co' } as AccountSummary);
    const c = within(await card());
    expect(c.getByRole('checkbox', { name: 'Fusion pour Yuki Moreau' })).toBeEnabled();
    expect(c.getByRole('checkbox', { name: 'Fusion pour Inès Roche' })).toBeDisabled();
  });

  it('a plain member reads it without changing it', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(
      group({ members: [owner, yuki, lea, co], viewer: { memberId: 'wc-yuki', groupRole: 'member', canManage: false, isLeader: false } }),
    );
    renderPage({ ...account, id: 'acc-yuki' } as AccountSummary);
    const c = within(await card());
    expect(c.getByRole('checkbox', { name: 'Fusion pour Léa Bonnet' })).toBeChecked();
    expect(c.getByRole('checkbox', { name: 'Fusion pour Léa Bonnet' })).toBeDisabled();
    expect(c.getByRole('checkbox', { name: 'Fusion pour Moi' })).toBeDisabled();
  });

  it('surfaces the server’s refusal and keeps the toggle as it was', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ members: [owner, yuki] }));
    vi.mocked(api.updateGroupMember).mockRejectedValue({ message: 'Trop de changements de droits sur ce projet. Réessayez plus tard.' });
    renderPage();
    const c = within(await card());
    await userEvent.click(c.getByRole('checkbox', { name: 'Fusion pour Yuki Moreau' }));
    expect(await c.findByRole('alert')).toHaveTextContent('Trop de changements de droits sur ce projet.');
    expect(c.getByRole('checkbox', { name: 'Fusion pour Yuki Moreau' })).not.toBeChecked();
  });
});

describe('5D — states', () => {
  it('shows a loading status before the group resolves', () => {
    vi.mocked(api.getGroupMembers).mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByRole('status', { name: 'Chargement…' })).toBeInTheDocument();
  });

  it('shows the error panel with a retry when the fetch fails', async () => {
    vi.mocked(api.getGroupMembers).mockRejectedValueOnce({ message: 'Projet introuvable' });
    renderPage();
    expect(await screen.findByText('Groupe indisponible')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });
});

describe('5D — « Modification en attente » and « Historique des parts » (CS-10)', () => {
  it('asks the member it reduces: Approuver sends their consent and swaps in the refreshed group', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ proposals: [pendingSplit({ viewerCanAnswer: true })] }));
    vi.mocked(api.answerGroupProposal).mockResolvedValue(group({ members: [{ ...owner, sharePct: 70 }, { ...yuki, sharePct: 30 }] }));
    renderPage();
    const pending = await screen.findByRole('region', { name: 'Modification en attente' });
    expect(within(pending).getByText('Moi propose un nouveau partage :')).toBeInTheDocument();
    expect(within(pending).getByText('60 % → 70 %')).toBeInTheDocument();
    expect(within(pending).getByText('0 accord sur 1')).toBeInTheDocument();
    expect(within(pending).getByText('expire dans 5 j')).toBeInTheDocument();
    expect(within(pending).getByText('En attente de : Yuki Moreau')).toBeInTheDocument();
    await userEvent.click(within(pending).getByRole('button', { name: 'Approuver' }));
    expect(api.answerGroupProposal).toHaveBeenCalledWith('lames-de-brume', 'prop-1', 'accept');
    expect(await screen.findByText('70 %')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Modification en attente' })).toBeNull();
  });

  it('the proposer withdraws their own proposal', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ proposals: [pendingSplit({ viewerIsProposer: true })] }));
    vi.mocked(api.withdrawGroupProposal).mockResolvedValue(group());
    renderPage();
    const pending = await screen.findByRole('region', { name: 'Modification en attente' });
    await userEvent.click(within(pending).getByRole('button', { name: 'Retirer la proposition' }));
    expect(api.withdrawGroupProposal).toHaveBeenCalledWith('lames-de-brume', 'prop-1');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Modification en attente' })).toBeNull());
  });

  it('Refuser sends the refusal', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ proposals: [pendingSplit({ viewerCanAnswer: true })] }));
    vi.mocked(api.answerGroupProposal).mockResolvedValue(group());
    renderPage();
    await userEvent.click(within(await screen.findByRole('region', { name: 'Modification en attente' })).getByRole('button', { name: 'Refuser' }));
    expect(api.answerGroupProposal).toHaveBeenCalledWith('lames-de-brume', 'prop-1', 'refuse');
  });

  it('reads the append-only history: changes, who proposed and accepted, refusals, the creation, and older pages', async () => {
    vi.mocked(api.getSplitHistory)
      .mockResolvedValueOnce({
        items: [
          {
            version: 3,
            at: '2026-08-28T10:00:00.000Z',
            reason: null,
            shares: [],
            changes: [{ name: 'Sofiane Ait', from: 12, to: 18 }],
            proposal: { proposerName: 'Théo Lambert', acceptedBy: ['Maya Chen'] },
            closed: [{ proposerName: 'Théo Lambert', status: 'refused', at: '2026-08-20T10:00:00.000Z', refusedBy: ['Nadia Berrada'] }],
          },
          { version: 2, at: '2026-07-02T10:00:00.000Z', reason: null, shares: [], changes: [{ name: 'Nadia Berrada', from: null, to: 22 }, { name: 'Théo Lambert', from: 40, to: 30 }], proposal: null, closed: [] },
        ],
        nextBefore: 2,
      })
      .mockResolvedValueOnce({
        items: [{ version: 1, at: '2026-03-14T10:00:00.000Z', reason: null, shares: [{ name: 'Théo Lambert', pct: 60 }, { name: 'Maya Chen', pct: 40 }], changes: [], proposal: null, closed: [] }],
        nextBefore: null,
      });
    renderPage();
    const history = await screen.findByRole('region', { name: 'Historique des parts' });
    const lines = await within(history).findAllByRole('listitem');
    expect(lines.map((l) => l.textContent)).toEqual([
      '28 août Sofiane 12 % → 18 %proposé par Théo, approuvé par Maya',
      '20 août proposition de Théo refusée par Nadia',
      '2 juil. Nadia entre à 22 %, Théo 40 % → 30 %',
    ]);
    await userEvent.click(within(history).getByRole('button', { name: 'Voir plus' }));
    expect(api.getSplitHistory).toHaveBeenLastCalledWith('lames-de-brume', 2);
    expect(await within(history).findByText('création : Théo 60 %, Maya 40 %')).toBeInTheDocument();
    expect(within(history).queryByRole('button', { name: 'Voir plus' })).toBeNull();
  });
});

