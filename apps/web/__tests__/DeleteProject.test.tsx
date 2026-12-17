// CS-16 « Supprimer le projet »: leader-only, two-step danger flow, confirm by typing the exact title. Owner 2026-12-17:
// deleting takes the published and scheduled chapters offline (no more « Dépubliez d'abord »); the dialog states the
// consequences with the server's counts and asks the readers acknowledgement while anything is online.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const h = vi.hoisted(() => ({ ctx: {} as Record<string, unknown>, push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock('../components/studio/StudioProject', () => ({ useStudioProject: () => h.ctx }));
vi.mock('../lib/api', () => ({ deleteProject: vi.fn(), getProjectDeletionPreview: vi.fn() }));

import * as api from '../lib/api';
import DeleteProject from '../components/studio/DeleteProject';
import { SessionContext } from '../lib/session';

const del = () => api.deleteProject as ReturnType<typeof vi.fn>;
const preview = () => api.getProjectDeletionPreview as ReturnType<typeof vi.fn>;
const PURGE = '2027-01-16T10:00:00.000Z';
const counts = (o: Record<string, number> = {}) => ({ published: 0, scheduled: 0, openCalls: 0, members: 2, supports: 0, purgeAt: PURGE, ...o });
const ACK = /Je comprends que le lectorat n’aura plus accès à ces chapitres/;

function mount(o: { isLeader?: boolean; chapters?: { status: string }[] } = {}) {
  h.ctx = {
    slug: 'lame-de-fond',
    workspace: { title: 'Lame de fond', chapters: o.chapters ?? [{ status: 'draft' }], viewer: { isLeader: o.isLeader ?? true } },
  };
  const user = userEvent.setup();
  render(<DeleteProject />);
  return user;
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  del().mockResolvedValue({ deletedAt: 'x', purgeAt: 'y' });
  preview().mockResolvedValue(counts());
});

describe('CS-16 DeleteProject', () => {
  it('renders nothing for a co-leader, a member or a non-member', () => {
    mount({ isLeader: false });
    expect(screen.queryByRole('button', { name: 'Supprimer le projet' })).toBeNull();
  });

  it('opens a dialog whose red button stays disabled until the exact title is typed', async () => {
    const user = mount();
    await user.click(screen.getByRole('button', { name: 'Supprimer le projet' }));
    const confirm = screen.getByRole('button', { name: 'Supprimer définitivement' });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText(/Tapez le titre exact/), 'lame de fond');
    expect(confirm).toBeDisabled();
    await user.clear(screen.getByLabelText(/Tapez le titre exact/));
    await user.type(screen.getByLabelText(/Tapez le titre exact/), 'Lame de fond');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(del()).toHaveBeenCalledWith('lame-de-fond', { title: 'Lame de fond', acknowledge: false }));
    expect(h.push).toHaveBeenCalledWith('/projets');
  });

  it('hands focus back to the trigger when the dialog is cancelled', async () => {
    const user = mount();
    const trigger = screen.getByRole('button', { name: 'Supprimer le projet' });
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(trigger).toHaveFocus();
  });

  it('shows the server explanation and keeps the dialog when the delete is refused', async () => {
    del().mockRejectedValue({ message: 'Le titre saisi ne correspond pas au titre du projet.' });
    const user = mount();
    await user.click(screen.getByRole('button', { name: 'Supprimer le projet' }));
    await user.type(screen.getByLabelText(/Tapez le titre exact/), 'Lame de fond');
    await user.click(screen.getByRole('button', { name: 'Supprimer définitivement' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Le titre saisi ne correspond pas');
    expect(h.push).not.toHaveBeenCalled();
  });

  // Owner decision 2026-12-15 (Q1): « No restore for now ». Nothing on the card or in the dialog promises one.
  it('promises no restore: the card and the dialog give the purge delay only', async () => {
    const user = mount();
    expect(document.body.textContent).not.toMatch(/restaur/i);
    expect(screen.getByText(/supprimé définitivement après 30 jours/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Supprimer le projet' }));
    expect(document.body.textContent).not.toMatch(/restaur/i);
  });

  it('is never blocked by a published chapter any more: the card opens the dialog', async () => {
    const user = mount({ chapters: [{ status: 'published', number: 3 } as never] });
    expect(screen.queryByText(/Dépubliez d’abord/)).toBeNull();
    const trigger = screen.getByRole('button', { name: 'Supprimer le projet' });
    expect(trigger).toBeEnabled();
    await user.click(trigger);
    expect(screen.getByRole('alertdialog', { name: 'Supprimer le projet' })).toBeInTheDocument();
  });

  it('states the consequences with the server counts: chapters taken offline, calls closed, people notified, purge date', async () => {
    preview().mockResolvedValue(counts({ published: 3, scheduled: 1, openCalls: 2, members: 2 }));
    const user = mount();
    await user.click(screen.getByRole('button', { name: 'Supprimer le projet' }));
    expect(preview()).toHaveBeenCalledWith('lame-de-fond');
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer le projet' });
    expect(await within(dialog).findByText('3 chapitres publiés et 1 programmé seront retirés de la lecture.')).toBeInTheDocument();
    expect(within(dialog).getByText('2 appels ouverts seront fermés.')).toBeInTheDocument();
    expect(within(dialog).getByText('Les 2 autres membres du groupe reçoivent une notification et perdent l’accès.')).toBeInTheDocument();
    expect(dialog).toHaveTextContent(/supprimé définitivement le 16 janvier 2027/);
    expect(dialog.textContent).not.toMatch(/—|·/);
  });

  it.each([
    [{ published: 1 }, '1 chapitre publié sera retiré de la lecture.'],
    [{ scheduled: 2 }, '2 chapitres programmés seront retirés de la lecture.'],
  ])('words a single kind of chapter on its own (%o)', async (c, line) => {
    preview().mockResolvedValue(counts(c));
    const user = mount();
    await user.click(screen.getByRole('button', { name: 'Supprimer le projet' }));
    expect(await screen.findByText(line)).toBeInTheDocument();
  });

  // Owner, 2026-12-17 (« Cancel and notify »): the supports stop with the project.
  it.each([
    [3, 'Les 3 soutiens en cours seront arrêtés, sans nouveau prélèvement.'],
    [1, 'Le soutien en cours sera arrêté, sans nouveau prélèvement.'],
  ])('says the live supports stop (%i)', async (supports, line) => {
    preview().mockResolvedValue(counts({ supports }));
    const user = mount();
    await user.click(screen.getByRole('button', { name: 'Supprimer le projet' }));
    expect(await screen.findByText(line)).toBeInTheDocument();
  });

  it('says nothing about supports when there is none', async () => {
    const user = mount();
    await user.click(screen.getByRole('button', { name: 'Supprimer le projet' }));
    await screen.findByText(/supprimé définitivement le/);
    expect(screen.queryByText(/soutien/)).toBeNull();
  });

  it('with chapters online, the red button also waits for the readers acknowledgement, and the request carries it', async () => {
    preview().mockResolvedValue(counts({ published: 1, scheduled: 1 }));
    const user = mount();
    await user.click(screen.getByRole('button', { name: 'Supprimer le projet' }));
    const ack = await screen.findByRole('checkbox', { name: ACK });
    const confirm = screen.getByRole('button', { name: 'Supprimer définitivement' });
    await user.type(screen.getByLabelText(/Tapez le titre exact/), 'Lame de fond');
    expect(confirm).toBeDisabled();
    await user.click(ack);
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(del()).toHaveBeenCalledWith('lame-de-fond', { title: 'Lame de fond', acknowledge: true }));
  });

  it('asks no acknowledgement when nothing is online (the owner case: a project not yet published)', async () => {
    const user = mount();
    await user.click(screen.getByRole('button', { name: 'Supprimer le projet' }));
    await screen.findByText(/supprimé définitivement le/);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText(/retiré/)).toBeNull();
  });

  it('a chapter published while the dialog was open: the refusal reloads the counts and the acknowledgement appears', async () => {
    preview().mockResolvedValueOnce(counts()).mockResolvedValueOnce(counts({ published: 1 }));
    del().mockRejectedValueOnce({ message: 'Confirmez que le lectorat n’aura plus accès aux chapitres en ligne et programmés.' });
    const user = mount();
    await user.click(screen.getByRole('button', { name: 'Supprimer le projet' }));
    await screen.findByText(/supprimé définitivement le/);
    await user.type(screen.getByLabelText(/Tapez le titre exact/), 'Lame de fond');
    await user.click(screen.getByRole('button', { name: 'Supprimer définitivement' }));
    expect(await screen.findByRole('checkbox', { name: ACK })).toBeInTheDocument();
    expect(screen.getByText('1 chapitre publié sera retiré de la lecture.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Supprimer définitivement' })).toBeDisabled();
    expect(h.push).not.toHaveBeenCalled();
  });

  it('keeps the red button disabled until the counts are known, and says so when they cannot be read', async () => {
    preview().mockRejectedValue({ message: 'Erreur réseau' });
    const user = mount();
    await user.click(screen.getByRole('button', { name: 'Supprimer le projet' }));
    await user.type(screen.getByLabelText(/Tapez le titre exact/), 'Lame de fond');
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de vérifier ce que la suppression retire');
    expect(screen.getByRole('button', { name: 'Supprimer définitivement' })).toBeDisabled();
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

describe('DeleteProject in « Voir en tant que »', () => {
  it('the delete is locked', () => {
    h.ctx = { slug: 'lame-de-fond', workspace: { title: 'Lame de fond', chapters: [{ status: 'draft' }], viewer: { isLeader: true } } };
    viewingAs(<DeleteProject />);
    locked(screen.getByRole('button', { name: 'Supprimer le projet' }));
  });
});
