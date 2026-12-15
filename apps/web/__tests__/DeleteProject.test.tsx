// CS-16 « Supprimer le projet »: leader-only, two-step danger flow, confirm by typing the exact title.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const h = vi.hoisted(() => ({ ctx: {} as Record<string, unknown>, push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock('../components/studio/StudioProject', () => ({ useStudioProject: () => h.ctx }));
vi.mock('../lib/api', () => ({ deleteProject: vi.fn() }));

import * as api from '../lib/api';
import DeleteProject from '../components/studio/DeleteProject';

const del = () => api.deleteProject as ReturnType<typeof vi.fn>;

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
    await waitFor(() => expect(del()).toHaveBeenCalledWith('lame-de-fond'));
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
    del().mockRejectedValue({ message: 'Dépubliez d’abord les chapitres publiés.' });
    const user = mount();
    await user.click(screen.getByRole('button', { name: 'Supprimer le projet' }));
    await user.type(screen.getByLabelText(/Tapez le titre exact/), 'Lame de fond');
    await user.click(screen.getByRole('button', { name: 'Supprimer définitivement' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Dépubliez d’abord');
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

  it('is blocked up front while a chapter is published or scheduled, and points to where to unpublish it', () => {
    mount({ chapters: [{ status: 'published', number: 3 } as never] });
    expect(screen.getByText(/Dépubliez d’abord les chapitres publiés/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ouvrir Publier' })).toHaveAttribute('href', '/projet/lame-de-fond/publier?ch=3');
    expect(screen.getByRole('button', { name: 'Supprimer le projet' })).toBeDisabled();
  });
});
