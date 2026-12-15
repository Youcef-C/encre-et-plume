import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, GroupActivityItem, GroupMemberDto, GroupMembersResponse, GroupProposalDto, WorkspacePage } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

// Studio 5B « Qui fait quoi » — the Groupe tab.
const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
const page = (id: string, holder: string | null) =>
  ({ id, title: `Page ${id}`, assignees: holder ? [{ accountId: holder, displayName: holder, avatar: null }] : [] }) as unknown as WorkspacePage;
vi.mock('../components/studio/StudioProject', () => ({
  useStudioProject: () => ({
    slug: 'lames-de-brume',
    workspace: { title: 'Lames de brume', pages: [page('1', 'acc-yuki'), page('2', 'acc-yuki'), page('3', 'acc-me'), page('4', null)] },
  }),
}));
vi.mock('../components/collab/InviteModal', () => ({
  default: ({ defaultProjectId, onClose }: { defaultProjectId: string; onClose: () => void }) => (
    <div role="dialog" aria-label="Proposer une collab" data-project={defaultProjectId}>
      <button type="button" onClick={onClose}>
        Fermer
      </button>
    </div>
  ),
}));
vi.mock('../lib/api', () => ({
  getGroupMembers: vi.fn(),
  answerGroupProposal: vi.fn(),
  getPresence: vi.fn(),
  getRelay: vi.fn(),
  updateGroupMember: vi.fn(),
  revokeGroupMember: vi.fn(),
}));

import * as api from '../lib/api';
import GroupeTab from '../components/studio/GroupeTab';

const account = { id: 'acc-me', displayName: 'Camille Roux' } as AccountSummary;

const owner: GroupMemberDto = {
  id: 'wc-owner',
  accountId: 'acc-me',
  name: 'Camille Roux',
  slug: 'camille',
  avatar: null,
  creatorRole: 'scenariste',
  isOwner: true,
  groupRole: 'leader',
  permissions: ['ecriture', 'corrections'],
  effectivePermissions: ['ecriture', 'corrections', 'fusion'],
  sharePct: 70,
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
  sharePct: 30,
};
const lea: GroupMemberDto = {
  ...yuki,
  id: 'wc-lea',
  accountId: 'acc-lea',
  name: 'Léa Bonnet',
  slug: 'lea',
  creatorRole: 'scenariste',
  permissions: [],
  effectivePermissions: [],
  sharePct: 0,
};
const group = (over: Partial<GroupMembersResponse> = {}): GroupMembersResponse => ({
  projectId: 'proj-1',
  projectTitle: 'Lames de brume',
  members: [owner, yuki, lea],
  pending: [
    { invitationId: 'inv-1', name: 'Théo M.', avatar: null, slug: 'theo', creatorRole: 'dessinateur', invitedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() },
  ],
  activity: [
    { kind: 'invited', at: '2026-12-01T10:00:00.000Z', actorName: 'Camille Roux', targetName: 'Théo M.', creatorRole: 'dessinateur' },
  ],
  proposals: [],
  viewer: { memberId: 'wc-owner', groupRole: 'leader', canManage: true, isLeader: true },
  splitTotal: 100,
  ...over,
});

function renderTab(acc: AccountSummary = account) {
  return render(
    <SessionContext.Provider value={{ account: acc, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <GroupeTab />
    </SessionContext.Provider>,
  );
}

const rowOf = (name: string) => screen.getByText(name, { selector: 'b' }).closest('.ep-groupe-row') as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getGroupMembers).mockResolvedValue(group());
  vi.mocked(api.getPresence).mockResolvedValue({
    items: [
      { userId: 'acc-me', online: true, lastSeen: new Date().toISOString() },
      { userId: 'acc-yuki', online: false, lastSeen: new Date(Date.now() - 20 * 60_000).toISOString() },
      { userId: 'acc-lea', online: false, lastSeen: null },
    ],
  });
  vi.mocked(api.getRelay).mockResolvedValue({
    events: [
      { id: 'r1', kind: 'handoff', pageId: '1', chapterId: 'c1', actorId: 'acc-me', actorName: 'Camille Roux', toId: 'acc-yuki', toName: 'Yuki Moreau', stage: null, note: null, createdAt: '2026-12-05T10:00:00.000Z' },
    ],
    nextCursor: null,
    heldSince: {},
  });
});

describe('5B — members table', () => {
  it('renders the redesign header, the sections and the TOI / FONDATION tags', async () => {
    renderTab();
    expect(await screen.findByRole('heading', { name: 'Qui fait quoi' })).toBeInTheDocument();
    expect(screen.getByText('Groupe').closest('.ep-eyebrow')).toHaveTextContent('Groupe Lames de brume');
    expect(screen.getByRole('link', { name: 'Rôles & droits ›' })).toHaveAttribute('href', '/projet/lames-de-brume/groupe');
    expect(screen.getByText('Actifs').closest('.ep-groupe-section')).toHaveTextContent('Actifs 3 membres');
    expect(screen.getByText('2 dans le partage des revenus')).toBeInTheDocument();
    expect(screen.getByText('Invitées').closest('.ep-groupe-section')).toHaveTextContent('Invitées 1');
    const me = rowOf('Camille Roux');
    expect(within(me).getByText('TOI')).toBeInTheDocument();
    expect(within(me).getByText('FONDATION')).toBeInTheDocument();
    expect(screen.getByRole('separator', { name: 'Redimensionner la colonne de droite' })).toHaveAttribute('aria-valuenow', '262');
  });

  it('derives rôle, peut, planches (first assignee) and vu (presence) per member', async () => {
    renderTab();
    await screen.findByText('Yuki Moreau', { selector: 'b' });
    const me = rowOf('Camille Roux');
    expect(within(me).getByText(/Fondation/)).toBeInTheDocument();
    expect(within(me).getByText('Tout, y compris gérer le groupe')).toBeInTheDocument();
    expect(within(me).getByLabelText('1 planche en main')).toHaveTextContent('1');
    expect(await within(me).findByText('en ligne')).toBeInTheDocument();
    const y = rowOf('Yuki Moreau');
    expect(within(y).getByText('Dessin')).toBeInTheDocument();
    expect(within(y).getByText(/Écrire, déposer, corriger, valider/)).toBeInTheDocument();
    expect(within(y).getByLabelText('2 planches en main')).toHaveTextContent('2');
    expect(await within(y).findByText('il y a 20 min')).toBeInTheDocument();
    const l = rowOf('Léa Bonnet');
    expect(within(l).getByText('Lecture seule')).toBeInTheDocument();
    expect(within(l).getByText('Lire, relancer')).toBeInTheDocument();
  });

  it('shows invitees with the craft they would join with and when they were invited — no « Relancer »', async () => {
    renderTab();
    const t = await screen.findByText('Théo M.', { selector: 'b' });
    const row = t.closest('.ep-groupe-row') as HTMLElement;
    expect(within(row).getByText('Dessin')).toBeInTheDocument();
    expect(within(row).getByText('invitation il y a 2 j')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Relancer' })).toBeNull();
  });

  it('never renders a check/cross character (emoji rule)', async () => {
    const { container } = renderTab();
    await screen.findByText('Yuki Moreau', { selector: 'b' });
    expect(container.textContent ?? '').not.toMatch(/[✓✔✅✕✖❌✗]/);
  });
});

describe('5B — « Rôle ▾ » menu', () => {
  it('lists the four roles with « actuel » on the current one', async () => {
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'Rôle de Yuki Moreau' }));
    const menu = screen.getByRole('menu', { name: 'Rôle de Yuki Moreau' });
    expect(within(menu).getByText('Rôle').parentElement).toHaveTextContent('Rôle Yuki Moreau');
    for (const r of ['Scénario', 'Dessin', 'Lettrage', 'Lecture seule']) expect(within(menu).getByRole('menuitem', { name: new RegExp(r) })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: /Dessin/ })).toHaveTextContent('actuel');
    expect(within(menu).getByRole('menuitem', { name: /Part des revenus/ })).toHaveTextContent('30 %');
    expect(within(menu).queryByText('Transférer la fondation')).toBeNull(); // no consent-respecting API
  });

  it('a craft pick sets the credit through PATCH /members/:id', async () => {
    vi.mocked(api.updateGroupMember).mockResolvedValue(group());
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'Rôle de Yuki Moreau' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Lettrage/ }));
    expect(api.updateGroupMember).toHaveBeenCalledWith('wc-yuki', { creatorRole: 'lettreur' });
  });

  it('« Lecture seule » clears the rights; a craft pick restores the default ones', async () => {
    vi.mocked(api.updateGroupMember).mockResolvedValue(group());
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'Rôle de Yuki Moreau' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Lecture seule/ }));
    expect(api.updateGroupMember).toHaveBeenCalledWith('wc-yuki', { permissions: [] });
    await userEvent.click(await screen.findByRole('button', { name: 'Rôle de Léa Bonnet' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Scénario/ }));
    expect(api.updateGroupMember).toHaveBeenLastCalledWith('wc-lea', { creatorRole: 'scenariste', permissions: ['ecriture', 'corrections'] });
  });

  // Owner decision 2026-12-15 (Q2, fix round 1): « Lecture seule » clears « Fusion » too; a craft pick keeps it.
  it('« Lecture seule » clears « Fusion »; a craft pick from read-only keeps it', async () => {
    const base = group();
    const withFusion = group({
      members: base.members.map((m) =>
        m.id === 'wc-yuki'
          ? { ...m, permissions: ['ecriture', 'corrections', 'fusion'], effectivePermissions: ['ecriture', 'corrections', 'fusion'] }
          : m.id === 'wc-lea'
            ? { ...m, permissions: ['fusion'], effectivePermissions: ['fusion'] }
            : m,
      ),
    });
    vi.mocked(api.getGroupMembers).mockResolvedValue(withFusion);
    vi.mocked(api.updateGroupMember).mockResolvedValue(withFusion);
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'Rôle de Yuki Moreau' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Lecture seule/ }));
    expect(api.updateGroupMember).toHaveBeenCalledWith('wc-yuki', { permissions: [] });
    await userEvent.click(await screen.findByRole('button', { name: 'Rôle de Léa Bonnet' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Scénario/ }));
    expect(api.updateGroupMember).toHaveBeenLastCalledWith('wc-lea', { creatorRole: 'scenariste', permissions: ['ecriture', 'corrections', 'fusion'] });
  });

  it('« Lecture seule » is locked on a leader row and the owner cannot be removed', async () => {
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'Rôle de Camille Roux' }));
    expect(screen.getByRole('menuitem', { name: /Lecture seule/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('menuitem', { name: 'Retirer du projet' })).toBeNull();
  });

  it('another co-leader is removed by PROPOSAL (their consent or every other leader’s); a plain member after a danger confirm', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ members: [owner, { ...yuki, groupRole: 'coleader' }, lea] }));
    vi.mocked(api.revokeGroupMember)
      .mockResolvedValueOnce(group({ members: [owner, { ...yuki, groupRole: 'coleader' }, lea] })) // a proposal: nobody leaves yet
      .mockResolvedValueOnce(group({ members: [owner, { ...yuki, groupRole: 'coleader' }] }));
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'Rôle de Yuki Moreau' }));
    expect(screen.queryByRole('menuitem', { name: 'Retirer du projet' })).toBeNull();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Proposer de retirer du projet' }));
    const proposal = await screen.findByRole('alertdialog');
    expect(within(proposal).getByText('Proposer de retirer Yuki Moreau du projet ?')).toBeInTheDocument();
    expect(proposal).toHaveTextContent('Rien ne change tant que Yuki Moreau, ou chacun des autres responsables, ne l’a pas accepté.');
    await userEvent.click(within(proposal).getByRole('button', { name: 'Proposer' }));
    expect(api.revokeGroupMember).toHaveBeenCalledWith('wc-yuki');
    await userEvent.click(screen.getByRole('button', { name: 'Rôle de Léa Bonnet' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Retirer du projet' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Retirer Léa Bonnet du projet ?')).toBeInTheDocument();
    // A removal retires the membership, never the credit (droit de paternité).
    expect(dialog).toHaveTextContent('Son crédit sur l\'œuvre et les revenus déjà gagnés restent à son nom.');
    const confirm = within(dialog).getByRole('button', { name: 'Retirer' });
    expect(confirm).toHaveClass('ep-btn-danger');
    await userEvent.click(confirm);
    expect(api.revokeGroupMember).toHaveBeenCalledWith('wc-lea');
  });

  it('surfaces the server’s French message when a change is refused', async () => {
    vi.mocked(api.updateGroupMember).mockRejectedValue({ message: 'Rétrograder une personne responsable exige son accord.' });
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'Rôle de Yuki Moreau' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Lettrage/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Rétrograder une personne responsable exige son accord.');
  });

  // Leaving is everyone's own call: a plain member (no « gérer le groupe ») quits from their own row.
  it('« Quitter le projet » on your own row: danger confirm, then back to « Mes projets »', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(
      group({ viewer: { memberId: 'wc-yuki', groupRole: 'member', canManage: false, isLeader: false } }),
    );
    vi.mocked(api.revokeGroupMember).mockResolvedValue(group({ members: [owner, lea] }));
    renderTab({ id: 'acc-yuki', displayName: 'Yuki Moreau' } as AccountSummary);
    // Not on someone else's row…
    await userEvent.click(await screen.findByRole('button', { name: 'Plus d’actions pour Léa Bonnet' }));
    expect(screen.queryByRole('menuitem', { name: 'Quitter le projet' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    // …only on their own.
    await userEvent.click(screen.getByRole('button', { name: 'Plus d’actions pour Yuki Moreau' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Quitter le projet' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Quitter le projet ?')).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Votre crédit sur l'œuvre et les revenus déjà gagnés restent à votre nom.");
    expect(dialog).toHaveTextContent('Votre part de 30 % revient à la fondation pour la suite.');
    const confirm = within(dialog).getByRole('button', { name: 'Quitter' });
    expect(confirm).toHaveClass('ep-btn-danger');
    await userEvent.click(confirm);
    expect(api.revokeGroupMember).toHaveBeenCalledWith('wc-yuki');
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/projets'));
  });

  it('the owner has no « Quitter le projet » (the project is theirs)', async () => {
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'Plus d’actions pour Camille Roux' }));
    expect(screen.queryByRole('menuitem', { name: 'Quitter le projet' })).toBeNull();
  });

  it('the ⋯ menu proposes to demote another co-leader (never applied by the menu itself)', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ members: [owner, { ...yuki, groupRole: 'coleader' }, lea] }));
    vi.mocked(api.updateGroupMember).mockResolvedValue(group());
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'Plus d’actions pour Yuki Moreau' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Proposer de passer en membre' }));
    expect(api.updateGroupMember).toHaveBeenCalledWith('wc-yuki', { groupRole: 'member' });
  });

  it('the ⋯ menu offers « Nommer co-responsable » to a manager on a plain member', async () => {
    vi.mocked(api.updateGroupMember).mockResolvedValue(group());
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'Plus d’actions pour Yuki Moreau' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Nommer co-responsable' }));
    expect(api.updateGroupMember).toHaveBeenCalledWith('wc-yuki', { groupRole: 'coleader' });
  });
});

describe('5B — viewer rights and side cards', () => {
  it('a plain member reads the group: no « Rôle ▾ », no « ＋ Inviter »', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(
      group({ viewer: { memberId: 'wc-yuki', groupRole: 'member', canManage: false, isLeader: false } }),
    );
    renderTab({ ...account, id: 'acc-yuki' } as AccountSummary);
    await screen.findByText('Yuki Moreau', { selector: 'b' });
    expect(screen.queryByRole('button', { name: /^Rôle de/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '＋ Inviter' })).toBeNull();
  });

  it('« ＋ Inviter » opens the MC-3 invite modal on this project', async () => {
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: '＋ Inviter' }));
    expect(screen.getByRole('dialog', { name: 'Proposer une collab' })).toHaveAttribute('data-project', 'proj-1');
  });

  it('the revenue card lists the members in the split; the activity merges invitations and the relay, newest first', async () => {
    renderTab();
    expect(await screen.findByText('Partage des revenus')).toBeInTheDocument();
    const split = within(screen.getByText('Partage des revenus').closest('.ep-groupe-split') as HTMLElement);
    expect(split.getByText('Camille').parentElement).toHaveTextContent('Camille fondation');
    expect(split.getByText('Yuki').parentElement).toHaveTextContent('Yuki dessin');
    expect(split.queryByText('Léa')).toBeNull(); // 0 % → not in the split
    const items = await screen.findAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Camille a passé la main à Yuki (Page 1)');
    expect(items[1]).toHaveTextContent('Camille a invité Théo (dessin)');
  });

  // CLAUDE.md « every such change lands in an append-only history the whole group can read ».
  it('the activity shows the group history: removals, departures, role / leadership / share changes', async () => {
    vi.mocked(api.getRelay).mockResolvedValue({ events: [], nextCursor: null, heldSince: {} });
    const ev = (kind: GroupActivityItem['kind'], day: number, o: Partial<GroupActivityItem> = {}): GroupActivityItem => ({
      kind,
      at: `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`,
      actorName: 'Camille Roux',
      targetName: 'Yuki Moreau',
      creatorRole: null,
      ...o,
    });
    vi.mocked(api.getGroupMembers).mockResolvedValue(
      group({
        activity: [
          ev('removed', 9),
          ev('left', 8, { actorName: 'Léa Bonnet', targetName: null }),
          ev('leader_changed', 7, { groupRole: 'coleader' }),
          ev('leader_changed', 6, { actorName: 'Yuki Moreau', targetName: null, groupRole: 'member' }),
          ev('role_changed', 5, { creatorRole: 'lettreur' }),
          ev('role_changed', 4, { targetName: 'Léa Bonnet', permissions: [] }),
          ev('role_changed', 3, { permissions: ['ecriture', 'corrections', 'fusion'] }),
          ev('share_changed', 2, { share: { from: 0, to: 30 } }),
        ],
      }),
    );
    renderTab();
    const feed = within((await screen.findByText('Activité du groupe')).closest('.ep-groupe-activity') as HTMLElement);
    const items = await feed.findAllByRole('listitem');
    expect(items.map((li) => li.querySelector('.ep-parts > :nth-child(2)')?.textContent)).toEqual([
      'Camille a retiré Yuki du projet',
      'Léa a quitté le projet',
      'Camille a passé Yuki en co-responsable',
      'Yuki est désormais membre',
      'Camille a changé le rôle de Yuki (lettrage)',
      'Camille a changé le rôle de Léa (lecture seule)',
      'Camille a modifié les droits de Yuki',
      'Camille a changé la part de Yuki : 0 % → 30 %',
    ]);
  });

  // Owner decision 2026-12-15 (Q2): every « Fusion » change lands in the history the whole group reads.
  it('the activity says who granted or revoked « Fusion »', async () => {
    vi.mocked(api.getRelay).mockResolvedValue({ events: [], nextCursor: null, heldSince: {} });
    const ev = (day: number, fusion: boolean): GroupActivityItem => ({
      kind: 'role_changed',
      at: `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`,
      actorName: 'Camille Roux',
      targetName: 'Yuki Moreau',
      creatorRole: null,
      permissions: fusion ? ['ecriture', 'fusion'] : ['ecriture'],
      fusion,
    });
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ activity: [ev(9, false), ev(8, true)] }));
    renderTab();
    const feed = within((await screen.findByText('Activité du groupe')).closest('.ep-groupe-activity') as HTMLElement);
    const items = await feed.findAllByRole('listitem');
    expect(items.map((li) => li.querySelector('.ep-parts > :nth-child(2)')?.textContent)).toEqual([
      'Camille a retiré le droit « Fusion » à Yuki',
      'Camille a donné le droit « Fusion » à Yuki',
    ]);
  });

  it('CS-11: the activity shows the rights & licence history with its version', async () => {
    vi.mocked(api.getRelay).mockResolvedValue({ events: [], nextCursor: null, heldSince: {} });
    const ev = (kind: GroupActivityItem['kind'], day: number, actorName: string): GroupActivityItem => ({
      kind, at: `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`, actorName, targetName: null, creatorRole: null, rightsVersion: 2,
    });
    vi.mocked(api.getGroupMembers).mockResolvedValue(
      group({
        activity: [
          ev('rights_consented', 9, 'Yuki Moreau'),
          ev('rights_changed', 8, 'Camille Roux'),
          { ...ev('rights_changed', 7, 'Camille Roux'), rightsVersion: 3, rightsChange: { ownership: { from: 'equal', to: 'sole' }, granted: ['espace_editeurs'], withdrawn: ['concours'], notesChanged: true } },
        ],
      }),
    );
    renderTab();
    const feed = within((await screen.findByText('Activité du groupe')).closest('.ep-groupe-activity') as HTMLElement);
    const items = await feed.findAllByRole('listitem');
    expect(items.map((li) => li.querySelector('.ep-parts > :nth-child(2)')?.textContent)).toEqual([
      'Yuki a accepté les droits & licence (version 2)',
      'Camille a modifié les droits & licence (version 2)',
      "Camille a modifié les droits & licence (version 3) : Copropriété à parts égales → Propriétaire unique ; retiré : participation aux concours ; accordé : visibilité dans l'espace éditeurs ; précisions modifiées",
    ]);
  });

  it('MC-3 Mode B: the activity shows join requests and the leaders\' outcome', async () => {
    vi.mocked(api.getRelay).mockResolvedValue({ events: [], nextCursor: null, heldSince: {} });
    const ev = (kind: GroupActivityItem['kind'], day: number): GroupActivityItem => ({
      kind, at: `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`, actorName: 'Inès Roche', targetName: null, creatorRole: 'dessinateur',
    });
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ activity: [ev('joined', 9), ev('join_declined', 8), ev('join_requested', 7)] }));
    renderTab();
    const feed = within((await screen.findByText('Activité du groupe')).closest('.ep-groupe-activity') as HTMLElement);
    const items = await feed.findAllByRole('listitem');
    expect(items.map((li) => li.querySelector('.ep-parts > :nth-child(2)')?.textContent)).toEqual([
      'Inès a rejoint le projet',
      'La demande d’Inès a été refusée',
      'Inès demande à rejoindre le projet (dessin)',
    ]);
  });

  it('PUB-1: the activity says who unpublished which chapter', async () => {
    vi.mocked(api.getRelay).mockResolvedValue({ events: [], nextCursor: null, heldSince: {} });
    vi.mocked(api.getGroupMembers).mockResolvedValue(
      group({ activity: [{ kind: 'chapter_unpublished', at: '2026-12-15T10:00:00.000Z', actorName: 'Camille Roux', targetName: null, creatorRole: null, chapterNumber: 3 }] }),
    );
    renderTab();
    const feed = within((await screen.findByText('Activité du groupe')).closest('.ep-groupe-activity') as HTMLElement);
    const [item] = await feed.findAllByRole('listitem');
    expect(item!.querySelector('.ep-parts > :nth-child(2)')?.textContent).toBe('Camille a dépublié le chapitre 3');
  });
});

describe('5B — CS-10 proposals', () => {
  const proposal = (o: Partial<GroupProposalDto> = {}): GroupProposalDto => ({
    id: 'prop-9',
    kind: 'revoke',
    proposerName: 'Camille Roux',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 9 * 86_400_000 + 3_600_000).toISOString(),
    subjectName: 'Yuki Moreau',
    toGroupRole: null,
    changes: [],
    needed: 1,
    accepted: 0,
    awaiting: ['Léa Bonnet'],
    viewerAnswer: null,
    viewerCanAnswer: true,
    viewerIsProposer: false,
    ...o,
  });

  it('a pending removal waits in the aside; the person asked approves it from there', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ proposals: [proposal()] }));
    vi.mocked(api.answerGroupProposal).mockResolvedValue(group());
    renderTab();
    const card = await screen.findByRole('region', { name: 'Modification en attente' });
    expect(card).toHaveTextContent('Camille Roux propose de retirer Yuki Moreau du projet.');
    expect(within(card).getByText('0 accord sur 1')).toBeInTheDocument();
    expect(within(card).getByText('expire dans 9 j')).toBeInTheDocument();
    expect(within(card).getByText('L’accord de Yuki Moreau suffit aussi.')).toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', { name: 'Approuver' }));
    expect(api.answerGroupProposal).toHaveBeenCalledWith('lames-de-brume', 'prop-9', 'accept');
    expect(await screen.findByText('Activité du groupe')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Modification en attente' })).toBeNull();
  });

  it('a split proposal is answered on « Rôles & droits », not here', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ proposals: [proposal({ kind: 'split', subjectName: null, changes: [{ name: 'Yuki Moreau', from: 40, to: 30 }] })] }));
    renderTab();
    await screen.findByText('Activité du groupe');
    expect(screen.queryByRole('region', { name: 'Modification en attente' })).toBeNull();
  });

  it('the activity shows proposals and answers', async () => {
    vi.mocked(api.getRelay).mockResolvedValue({ events: [], nextCursor: null, heldSince: {} });
    const ev = (o: Partial<GroupActivityItem>, day: number): GroupActivityItem => ({
      kind: 'proposal_made', at: `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`, actorName: 'Camille Roux', targetName: null, creatorRole: null, ...o,
    });
    vi.mocked(api.getGroupMembers).mockResolvedValue(
      group({
        activity: [
          ev({ kind: 'proposal_answered', actorName: 'Léa Bonnet', targetName: 'Camille Roux', proposal: { kind: 'split', decision: 'refuse' } }, 9),
          ev({ kind: 'proposal_answered', actorName: 'Yuki Moreau', targetName: 'Camille Roux', proposal: { kind: 'demote', decision: 'accept' } }, 8),
          ev({ targetName: 'Yuki Moreau', proposal: { kind: 'demote', toGroupRole: 'member' } }, 7),
          ev({ targetName: 'Yuki Moreau', proposal: { kind: 'revoke' } }, 6),
          ev({ proposal: { kind: 'split', changes: [{ name: 'Yuki Moreau', from: 18, to: 22 }, { name: 'Camille Roux', from: 30, to: 26 }] } }, 5),
          ev({ proposal: { kind: 'split', changes: [{ name: 'Léa Bonnet', from: 0, to: 10 }], progress: { accepted: 1, needed: 2 } } }, 4),
          ev({ kind: 'proposal_withdrawn', proposal: { kind: 'split' } }, 3),
        ],
      }),
    );
    renderTab();
    const feed = within((await screen.findByText('Activité du groupe')).closest('.ep-groupe-activity') as HTMLElement);
    const items = await feed.findAllByRole('listitem');
    expect(items.map((li) => li.querySelector('.ep-parts > :nth-child(2)')?.textContent)).toEqual([
      'Léa a refusé la proposition de Camille',
      'Yuki a approuvé la proposition de Camille',
      'Camille propose de passer Yuki en membre',
      'Camille propose de retirer Yuki du projet',
      'Camille propose Yuki à 22 %, Camille à 26 %',
      'Camille propose Léa à 10 % 1 accord sur 2',
      'Camille a retiré sa proposition',
    ]);
  });
});

