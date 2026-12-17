import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminReportDetail, AdminReportsResponse } from '@encre-et-plume/shared';
import type { AccountSummary } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import ReportsAdmin from '../components/admin/ReportsAdmin';

const api = vi.hoisted(() => ({ adminList: vi.fn(), adminBulk: vi.fn(), adminExportUrl: vi.fn(() => '/export'), getAdminReport: vi.fn(), getAdminReportPerson: vi.fn(), actOnReport: vi.fn() }));
vi.mock('../lib/api', () => api);
let search = '';
const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }), usePathname: () => '/admin/signalements', useSearchParams: () => new URLSearchParams(search) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const item = { id: 'r1', targetType: 'work', targetTitle: 'Néon Sutra', targetOwnerName: 'Aya', reason: 'spam', status: 'queued', createdAt: '2026-12-01T10:00:00.000Z' } as const;
const LIST: AdminReportsResponse = { items: [item, { ...item, id: 'r2', targetType: 'profile', targetTitle: 'Théo M.', reason: 'usurpation', status: 'reviewing' }], total: 2, page: 1, size: 25 };
const DETAIL: AdminReportDetail = {
  ...item, targetId: 'w1', targetPath: '/oeuvre/neon-sutra', details: 'Pub répétée', reporterName: 'Sam', resolvedByName: null, resolvedAt: null, resolutionNote: null, targetStatus: null, targetBanned: false, history: [],
};

beforeEach(() => {
  api.adminList.mockReset().mockResolvedValue(LIST);
  api.getAdminReport.mockReset().mockResolvedValue(DETAIL);
  api.actOnReport.mockReset();
  api.getAdminReportPerson.mockReset().mockResolvedValue({ displayName: 'Aya Kimura' });
  replace.mockReset();
});

describe('ReportsAdmin (AD-2)', () => {
  it('lists the reports as a table with text statuses and row actions', async () => {
    render(<ReportsAdmin />);
    expect(await screen.findByText('« Néon Sutra »')).toBeInTheDocument();
    for (const h of ['Date', 'Contenu', 'Motif', 'Statut', 'Actions']) expect(screen.getByRole('columnheader', { name: h })).toBeInTheDocument();
    expect(api.adminList).toHaveBeenCalledWith('/admin/reports', { q: undefined, sort: undefined, dir: undefined, page: 1, size: 25, filters: {} });
    expect(screen.getByText('à traiter')).toBeInTheDocument();
    expect(screen.getByText('en cours')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Examiner, Œuvre « Néon Sutra », Spam/ })).toBeInTheDocument();
  });

  it('shows « Aucun signalement » for an empty queue', async () => {
    api.adminList.mockResolvedValue({ items: [], total: 0, page: 1, size: 25 });
    render(<ReportsAdmin />);
    expect(await screen.findByText('Aucun signalement')).toBeInTheDocument();
  });

  it('opens the panel as a dialog with target link, motif, details and reporter', async () => {
    const user = userEvent.setup();
    render(<ReportsAdmin />);
    await user.click(await screen.findByRole('button', { name: /Examiner, Œuvre/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Examiner le signalement' });
    expect(await within(dialog).findByRole('link', { name: /Néon Sutra/ })).toHaveAttribute('href', '/oeuvre/neon-sutra');
    expect(within(dialog).getByText('Pub répétée')).toBeInTheDocument();
    expect(within(dialog).getByText('Sam')).toBeInTheDocument();
    expect(within(dialog).queryByRole('link', { name: 'Lire ses conversations' })).not.toBeInTheDocument(); // AD-11: a profile report only
  });

  it('takes a report up, and refetches the queue', async () => {
    api.actOnReport.mockResolvedValue({ ...DETAIL, status: 'reviewing' });
    const user = userEvent.setup();
    render(<ReportsAdmin />);
    await user.click(await screen.findByRole('button', { name: /Examiner, Œuvre/ }));
    await user.click(await screen.findByRole('button', { name: 'Prendre en charge' }));
    expect(api.actOnReport).toHaveBeenCalledWith('r1', { action: 'claim', note: undefined });
    expect(api.adminList).toHaveBeenCalledTimes(2);
  });

  it('blocks « Marquer comme traité » until a note is given', async () => {
    api.actOnReport.mockResolvedValue({ ...DETAIL, status: 'resolved' });
    const user = userEvent.setup();
    render(<ReportsAdmin />);
    await user.click(await screen.findByRole('button', { name: /Examiner, Œuvre/ }));
    await user.click(await screen.findByRole('button', { name: 'Marquer comme traité' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Indiquez le motif');
    expect(api.actOnReport).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Note interne'), 'Contenu retiré');
    await user.click(screen.getByRole('button', { name: 'Marquer comme traité' }));
    expect(api.actOnReport).toHaveBeenCalledWith('r1', { action: 'resolve', note: 'Contenu retiré' });
  });

  it('toasts a failed action and keeps the panel open', async () => {
    api.actOnReport.mockRejectedValue({ message: 'Ce signalement a déjà été pris en charge ou clos.' });
    const user = userEvent.setup();
    render(<ReportsAdmin />);
    await user.click(await screen.findByRole('button', { name: /Examiner, Œuvre/ }));
    await user.click(await screen.findByRole('button', { name: 'Rejeter' }));
    expect(await screen.findByText('Ce signalement a déjà été pris en charge ou clos.')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    render(<ReportsAdmin />);
    await user.click(await screen.findByRole('button', { name: /Examiner, Œuvre/ }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('refetches the panel and the queue when the action is rejected (409)', async () => {
    api.actOnReport.mockRejectedValue({ message: 'Ce signalement a déjà été pris en charge ou clos.' });
    const user = userEvent.setup();
    render(<ReportsAdmin />);
    await user.click(await screen.findByRole('button', { name: /Examiner, Œuvre/ }));
    await user.click(await screen.findByRole('button', { name: 'Rejeter' }));
    await screen.findByText('Ce signalement a déjà été pris en charge ou clos.');
    expect(api.getAdminReport).toHaveBeenCalledTimes(2);
    expect(api.adminList).toHaveBeenCalledTimes(2);
  });

  it('shows a spinner while the action runs and keeps focus on the acting button', async () => {
    let done!: (v: unknown) => void;
    api.actOnReport.mockReturnValue(new Promise((r) => (done = r)));
    const user = userEvent.setup();
    render(<ReportsAdmin />);
    await user.click(await screen.findByRole('button', { name: /Examiner, Œuvre/ }));
    const btn = await screen.findByRole('button', { name: 'Rejeter' });
    await user.click(btn);
    expect(await screen.findByText('Enregistrement en cours')).toBeInTheDocument();
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).toHaveFocus();
    done({ ...DETAIL, status: 'dismissed' });
    await waitFor(() => expect(screen.queryByText('Enregistrement en cours')).not.toBeInTheDocument());
  });

  it('reads the reporter and the target from the URL, so the user page links land filtered', async () => {
    search = 'reporter=u1&target=u2';
    render(<ReportsAdmin />);
    await screen.findByText('« Néon Sutra »');
    expect(api.adminList).toHaveBeenCalledWith('/admin/reports', expect.objectContaining({ filters: { reporter: ['u1'], target: ['u2'] } }));
    search = '';
  });

  it('shows a removable notice naming the person behind ?target, and removing it clears only that key', async () => {
    search = 'target=0190aaaa-0000-7000-8000-000000000002&status=a_traiter';
    const user = userEvent.setup();
    render(<ReportsAdmin />);
    expect(await screen.findByText('Signalements reçus par Aya Kimura')).toBeInTheDocument();
    expect(api.getAdminReportPerson).toHaveBeenCalledWith('0190aaaa-0000-7000-8000-000000000002');
    await user.click(screen.getByRole('button', { name: 'Retirer ce filtre' }));
    expect(replace).toHaveBeenCalledWith('/admin/signalements?status=a_traiter', { scroll: false });
    search = '';
  });

  it('names the reporter too, and shows no notice without the keys', async () => {
    search = 'reporter=0190aaaa-0000-7000-8000-000000000001';
    const { unmount } = render(<ReportsAdmin />);
    expect(await screen.findByText('Signalements faits par Aya Kimura')).toBeInTheDocument();
    unmount();
    search = '';
    render(<ReportsAdmin />);
    await screen.findByText('« Néon Sutra »');
    expect(screen.queryByRole('button', { name: 'Retirer ce filtre' })).not.toBeInTheDocument();
  });

  it('the row menu offers « Examiner »', async () => {
    const user = userEvent.setup();
    render(<ReportsAdmin />);
    await user.click((await screen.findAllByRole('button', { name: /Actions/ }))[0]);
    await user.click(await screen.findByRole('menuitem', { name: /Examiner, Œuvre « Néon Sutra »/ }));
    expect(await screen.findByRole('dialog', { name: 'Examiner le signalement' })).toBeInTheDocument();
  });

  it('bulk: a decision needs a note, then refreshes the nav badge', async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    window.addEventListener('admin-reports-changed', changed);
    api.adminBulk.mockResolvedValue({ done: 2, failed: [] });
    render(<ReportsAdmin />);
    await user.click(await screen.findByRole('checkbox', { name: 'Tout sélectionner' }));
    await user.click(screen.getByRole('button', { name: 'Classer sans suite' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Classer sans suite' }));
    expect(await within(dialog).findByText('Ce champ est obligatoire.')).toBeInTheDocument();
    expect(api.adminBulk).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText(/Note de décision/), 'Sans objet');
    await user.click(within(dialog).getByRole('button', { name: 'Classer sans suite' }));
    expect(api.adminBulk).toHaveBeenCalledWith('/admin/reports', { action: 'dismiss', note: 'Sans objet', ids: ['r1', 'r2'] });
    await waitFor(() => expect(changed).toHaveBeenCalled());
    window.removeEventListener('admin-reports-changed', changed);
  });


  describe('content moderation (AD-5)', () => {
    const COMMENT = { ...DETAIL, targetType: 'comment' as const, targetTitle: 'Commentaire de Aya', targetStatus: 'visible' as const };
    const open = async (detail: AdminReportDetail) => {
      api.getAdminReport.mockResolvedValue(detail);
      const user = userEvent.setup();
      render(<ReportsAdmin />);
      await user.click(await screen.findByRole('button', { name: /Examiner, Œuvre/ }));
      await screen.findByRole('dialog', { name: 'Examiner le signalement' });
      return user;
    };

    it('offers no content action on a profile report', async () => {
      await open({ ...DETAIL, targetType: 'profile', targetStatus: null });
      expect(screen.queryByRole('button', { name: 'Masquer le contenu' })).not.toBeInTheDocument();
    });

    it('AD-4: a work can be revoked (the note is the motif sent to the creators), never deleted', async () => {
      api.actOnReport.mockResolvedValue({ ...DETAIL, status: 'resolved', targetStatus: 'hidden' });
      const user = await open({ ...DETAIL, targetStatus: 'visible' });
      expect(screen.queryByRole('button', { name: 'Supprimer le contenu' })).not.toBeInTheDocument();
      expect(screen.getByText(/cette note est envoyée aux personnes créditées comme motif/)).toBeInTheDocument();
      await user.type(screen.getByLabelText('Note interne'), 'Plagiat avéré');
      await user.click(screen.getByRole('button', { name: 'Masquer le contenu' }));
      expect(api.actOnReport).toHaveBeenCalledWith('r1', { action: 'hide', note: 'Plagiat avéré' });
      expect(await screen.findByRole('button', { name: 'Rétablir le contenu' })).toBeInTheDocument();
    });

    it('hides the content with a note, closing the report in one call', async () => {
      api.actOnReport.mockResolvedValue({ ...COMMENT, status: 'resolved', targetStatus: 'hidden' });
      const user = await open(COMMENT);
      await user.click(screen.getByRole('button', { name: 'Masquer le contenu' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Indiquez le motif');
      expect(api.actOnReport).not.toHaveBeenCalled();
      await user.type(screen.getByLabelText('Note interne'), 'Insultes');
      await user.click(screen.getByRole('button', { name: 'Masquer le contenu' }));
      expect(api.actOnReport).toHaveBeenCalledWith('r1', { action: 'hide', note: 'Insultes' });
      expect(await screen.findByRole('button', { name: 'Rétablir le contenu' })).toBeInTheDocument();
    });

    it('deleting asks for confirmation first', async () => {
      api.actOnReport.mockResolvedValue({ ...COMMENT, status: 'resolved', targetStatus: 'deleted' });
      const user = await open(COMMENT);
      await user.type(screen.getByLabelText('Note interne'), 'Haineux');
      await user.click(screen.getByRole('button', { name: 'Supprimer le contenu' }));
      expect(api.actOnReport).not.toHaveBeenCalled();
      await user.click(await screen.findByRole('button', { name: 'Supprimer' }));
      expect(api.actOnReport).toHaveBeenCalledWith('r1', { action: 'remove', note: 'Haineux' });
    });

    it('restores hidden content, even on a closed report', async () => {
      api.actOnReport.mockResolvedValue({ ...COMMENT, status: 'resolved', targetStatus: 'visible' });
      const user = await open({ ...COMMENT, status: 'resolved', targetStatus: 'hidden' });
      expect(screen.queryByRole('button', { name: 'Masquer le contenu' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Rétablir le contenu' }));
      expect(api.actOnReport).toHaveBeenCalledWith('r1', { action: 'restore', note: undefined });
    });
  });
});

describe('ReportsAdmin (MC-10 message reports)', () => {
  const message = { ...DETAIL, id: 'r7', targetType: 'message' as const, targetTitle: null, targetOwnerName: 'Nadia B.', targetId: 'm1', targetPath: '/admin/messages/conv-1' };

  it('lists a message report by its sender, never its text', async () => {
    api.adminList.mockResolvedValue({ ...LIST, items: [{ ...item, id: 'r7', targetType: 'message', targetTitle: null, targetOwnerName: 'Nadia B.' }] });
    render(<ReportsAdmin />);
    expect(await screen.findByRole('button', { name: 'Examiner, Message privé, Spam' })).toBeInTheDocument();
    expect(screen.getByText('de Nadia B.')).toBeInTheDocument();
    expect(screen.queryByText(/indisponible/)).not.toBeInTheDocument();
  });

  it('the panel opens the conversation through AD-11 with this report as the purpose, and offers no content action', async () => {
    api.adminList.mockResolvedValue({ ...LIST, items: [{ ...item, id: 'r7', targetType: 'message', targetTitle: null, targetOwnerName: 'Nadia B.' }] });
    api.getAdminReport.mockResolvedValue(message);
    const user = userEvent.setup();
    render(<ReportsAdmin />);
    await user.click(await screen.findByRole('button', { name: /Examiner, Message/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Examiner le signalement' });
    expect(await within(dialog).findByRole('link', { name: 'Lire la conversation' })).toHaveAttribute('href', '/admin/messages/conv-1?motif=signalement&signalement=r7');
    expect(within(dialog).queryByRole('button', { name: 'Masquer le contenu' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Avertir Nadia B.' })).toBeInTheDocument(); // the sender can be sanctioned
  });

  it('« Retirer le message » asks first, with a note, then removes it (AD-5 two-step destroy)', async () => {
    api.getAdminReport.mockResolvedValue({ ...message, targetStatus: 'visible' });
    api.actOnReport.mockResolvedValue({ ...message, targetStatus: 'deleted', status: 'resolved' });
    api.adminList.mockResolvedValue({ ...LIST, items: [{ ...item, id: 'r7', targetType: 'message', targetTitle: null, targetOwnerName: 'Nadia B.' }] });
    const user = userEvent.setup();
    render(<ReportsAdmin />);
    await user.click(await screen.findByRole('button', { name: /Examiner, Message/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Examiner le signalement' });
    expect(within(dialog).queryByRole('button', { name: 'Masquer le contenu' })).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Note interne'), 'Insultes répétées');
    await user.click(within(dialog).getByRole('button', { name: 'Retirer le message' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Retirer ce message ?' });
    expect(confirm).toHaveTextContent('Message retiré par la modération');
    await user.click(within(confirm).getByRole('button', { name: 'Retirer' }));
    await waitFor(() => expect(api.actOnReport).toHaveBeenCalledWith('r7', { action: 'remove', note: 'Insultes répétées', durationHours: undefined }));
  });

  it('a removed message can be put back (« Rétablir le message »)', async () => {
    api.getAdminReport.mockResolvedValue({ ...message, targetStatus: 'deleted', status: 'resolved' });
    api.actOnReport.mockResolvedValue({ ...message, targetStatus: 'visible', status: 'resolved' });
    api.adminList.mockResolvedValue({ ...LIST, items: [{ ...item, id: 'r7', targetType: 'message', targetTitle: null, targetOwnerName: 'Nadia B.' }] });
    const user = userEvent.setup();
    render(<ReportsAdmin />);
    await user.click(await screen.findByRole('button', { name: /Examiner, Message/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Examiner le signalement' });
    await user.click(await within(dialog).findByRole('button', { name: 'Rétablir le message' }));
    await waitFor(() => expect(api.actOnReport).toHaveBeenCalledWith('r7', { action: 'restore', note: undefined, durationHours: undefined }));
  });
});

describe('ReportsAdmin (AD-6 ban action)', () => {
  const profile = { ...DETAIL, targetType: 'profile' as const, targetTitle: 'Théo M.', targetId: 'u9', targetPath: '/profil/theo' };
  const panel = async (role: 'admin' | 'maintainer') => {
    api.getAdminReport.mockResolvedValue(profile);
    const user = userEvent.setup();
    render(
      <SessionContext.Provider value={{ account: { id: 'a', role } as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <ReportsAdmin />
      </SessionContext.Provider>,
    );
    await user.click(await screen.findByRole('button', { name: /Examiner, Profil/ }));
    return { user, dialog: await screen.findByRole('dialog', { name: 'Examiner le signalement' }) };
  };

  it('an admin bans the reported profile: the note is the reason, confirmed first', async () => {
    api.actOnReport.mockResolvedValue({ ...profile, status: 'resolved', targetBanned: true });
    const { user, dialog } = await panel('admin');
    await user.click(await within(dialog).findByRole('button', { name: 'Bannir ce compte' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Indiquez le motif');
    await user.type(within(dialog).getByLabelText('Note interne'), 'Harcèlement');
    await user.click(within(dialog).getByRole('button', { name: 'Bannir ce compte' }));
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Bannir ce compte ?' })).getByRole('button', { name: 'Bannir' }));
    await waitFor(() => expect(api.actOnReport).toHaveBeenCalledWith('r2', { action: 'ban', note: 'Harcèlement' }));
  });

  it('is offered on any report with a single author (work, comment...), hidden when there is none or the author is banned', async () => {
    for (const [targetBanned, shown] of [[false, true], [null, false], [true, false]] as const) {
      api.getAdminReport.mockResolvedValue({ ...DETAIL, targetBanned });
      const user = userEvent.setup();
      const { unmount } = render(
        <SessionContext.Provider value={{ account: { id: 'a', role: 'admin' } as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
          <ReportsAdmin />
        </SessionContext.Provider>,
      );
      await user.click(await screen.findByRole('button', { name: /Examiner, Œuvre/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Examiner le signalement' });
      await within(dialog).findByText('Pub répétée');
      expect(!!within(dialog).queryByRole('button', { name: 'Bannir ce compte' })).toBe(shown);
      unmount();
    }
  });

  it("AD-11: a profile report opens the reported person's conversations (read-only, logged)", async () => {
    const { dialog } = await panel('maintainer');
    // The purpose travels with the read: the « signalement » motive and this report's id.
    expect(await within(dialog).findByRole('link', { name: 'Lire ses conversations' })).toHaveAttribute('href', '/admin/messages/personne/u9?motif=signalement&signalement=r1');
  });

  it('is offered to an admin only, on a profile that is not banned yet', async () => {
    const { dialog } = await panel('maintainer');
    await within(dialog).findByText('Pub répétée');
    expect(within(dialog).queryByRole('button', { name: 'Bannir ce compte' })).not.toBeInTheDocument();
  });

  it('AD-13: a maintainer warns or suspends the author (note required), the duration travels with the suspension', async () => {
    api.actOnReport.mockResolvedValue({ ...profile, status: 'resolved', targetBanned: false });
    const { user, dialog } = await panel('maintainer');
    await user.click(await within(dialog).findByRole('button', { name: /^Avertir/ }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Indiquez le motif');
    await user.type(within(dialog).getByLabelText('Note interne'), 'Ton agressif');
    await user.click(within(dialog).getByRole('button', { name: /^Avertir/ }));
    await waitFor(() => expect(api.actOnReport).toHaveBeenCalledWith('r2', { action: 'warn', note: 'Ton agressif' }));
  });

  it('AD-13: the buttons name the person; the duration appears only once Suspendre is chosen', async () => {
    const { dialog } = await panel('maintainer');
    expect(await within(dialog).findByRole('button', { name: /^Avertir / })).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: 'Durée de la suspension' })).not.toBeInTheDocument();
  });

  it('AD-13: Suspendre reveals the duration, then confirms and sends the chosen duration', async () => {
    api.actOnReport.mockResolvedValue({ ...profile, status: 'resolved', targetBanned: false });
    const { user, dialog } = await panel('maintainer');
    await within(dialog).findByText('Pub répétée');
    await user.type(within(dialog).getByLabelText('Note interne'), 'Spam');
    await user.click(within(dialog).getByRole('button', { name: /^Suspendre / }));
    await user.click(await within(dialog).findByRole('combobox', { name: 'Durée de la suspension' }));
    await user.click(await screen.findByRole('option', { name: '30 j' }));
    // The accessible name starts with the visible text (WCAG 2.5.3) and the consequence is spelled out before the click.
    const confirm = within(dialog).getByRole('button', { name: /^Suspendre .+ pendant 30 j$/ });
    expect(confirm).toHaveTextContent(/^Suspendre$/);
    expect(confirm).toHaveAccessibleDescription(/Pendant 30 j, le compte ne peut plus publier, commenter, écrire ni payer/);
    await user.click(confirm);
    await waitFor(() => expect(api.actOnReport).toHaveBeenCalledWith('r2', { action: 'suspend', note: 'Spam', durationHours: 720 }));
  });
});
