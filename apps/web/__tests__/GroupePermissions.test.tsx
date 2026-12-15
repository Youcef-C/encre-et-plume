import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, GroupMemberDto, GroupMembersResponse } from '@encre-et-plume/shared';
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
  updateRevenueSplit: vi.fn(),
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getGroupMembers).mockResolvedValue(group());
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

  it('omits the cards that have no data source (revenue, pending proposal, share history)', async () => {
    renderPage();
    await screen.findByRole('table');
    expect(screen.queryByText('Revenus du projet')).toBeNull();
    expect(screen.queryByText('Modification en attente')).toBeNull();
    expect(screen.queryByText('Historique des parts')).toBeNull();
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

  it('refuses (client-side mirror of the server rule) to take from another member’s share', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Modifier la part de Yuki Moreau' }));
    fireEvent.change(screen.getByLabelText('Votre part exacte'), { target: { value: '70' } });
    fireEvent.change(screen.getByLabelText('Part exacte de Yuki Moreau'), { target: { value: '30' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Seule la personne concernée peut réduire sa part.');
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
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
