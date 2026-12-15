import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, GroupActivityItem, GroupMemberDto, GroupMembersResponse, WorkspacePage } from '@encre-et-plume/shared';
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

  it('« Lecture seule » is locked on a leader row and the owner cannot be removed', async () => {
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'Rôle de Camille Roux' }));
    expect(screen.getByRole('menuitem', { name: /Lecture seule/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('menuitem', { name: 'Retirer du projet' })).toBeNull();
  });

  it('another co-leader is not removable (their consent) — a plain member is, after a danger confirm', async () => {
    vi.mocked(api.getGroupMembers).mockResolvedValue(group({ members: [owner, { ...yuki, groupRole: 'coleader' }, lea] }));
    vi.mocked(api.revokeGroupMember).mockResolvedValue(group({ members: [owner, { ...yuki, groupRole: 'coleader' }] }));
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'Rôle de Yuki Moreau' }));
    expect(screen.queryByRole('menuitem', { name: 'Retirer du projet' })).toBeNull();
    await userEvent.keyboard('{Escape}');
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
});
