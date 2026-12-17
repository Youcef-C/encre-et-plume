import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import { RoleSimulationProvider } from '../lib/role';

vi.mock('../lib/api', () => ({ getEditorAccess: vi.fn(), requestEditorVerification: vi.fn() }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ usePathname: () => '/espace-editeur', useRouter: () => ({ replace }) }));

import * as api from '../lib/api';
import EditorGate from '../components/espace-editeur/EditorGate';

const account = (over: Partial<AccountSummary>): AccountSummary => ({
  id: 'a1', displayName: 'Maison K', email: 'k@example.com', role: 'editor', verified: false, emailVerified: true,
  slug: 'k', avatar: null, createdAt: new Date().toISOString(), preferences: { theme: 'system', dmPolicy: 'requests' },
  needsCguReconsent: false, onboarded: true, isAdult: true, ...over,
});
const refresh = vi.fn();
const wrap = (a: AccountSummary | null) =>
  render(
    <SessionContext.Provider value={{ account: a, loading: false, refresh, logout: vi.fn() }}>
      <RoleSimulationProvider>
        <EditorGate><p>espace</p></EditorGate>
      </RoleSimulationProvider>
    </SessionContext.Provider>,
  );
const req = { id: 'r1', houseName: 'Maison K', website: null, message: null, status: 'pending' as const, createdAt: '2026-12-14T10:00:00.000Z', decidedAt: null, decisionNote: null };

beforeEach(() => vi.clearAllMocks());

describe('EditorGate (PE-1)', () => {
  it('shows the space to a verified editor, no API call', () => {
    wrap(account({ verified: true }));
    expect(screen.getByText('espace')).toBeInTheDocument();
    expect(api.getEditorAccess).not.toHaveBeenCalled();
  });

  it('shows the verification form, not the space, to an unverified editor, and submits it', async () => {
    vi.mocked(api.getEditorAccess).mockResolvedValue({ verified: false, request: null });
    vi.mocked(api.requestEditorVerification).mockResolvedValue(req);
    wrap(account({}));
    await userEvent.type(await screen.findByLabelText(/Nom de la maison/), 'Maison K');
    await userEvent.click(screen.getByRole('button', { name: 'Demander la vérification' }));
    expect(api.requestEditorVerification).toHaveBeenCalledWith({ houseName: 'Maison K' });
    expect(await screen.findByText('Demande envoyée')).toBeInTheDocument();
    expect(screen.queryByText('espace')).not.toBeInTheDocument();
  });

  it('shows the pending state without a form when a request is already open', async () => {
    vi.mocked(api.getEditorAccess).mockResolvedValue({ verified: false, request: req });
    wrap(account({}));
    expect(await screen.findByText('Demande envoyée')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Demander la vérification' })).not.toBeInTheDocument());
  });

  it('Task 22: lets an admin in (admins hold every staff power), no verification call', () => {
    wrap(account({ role: 'admin', verified: false }));
    expect(screen.getByText('espace')).toBeInTheDocument();
    expect(api.getEditorAccess).not.toHaveBeenCalled();
  });

  it('keeps hiding the space (404) from a maintainer, no request form', () => {
    wrap(account({ role: 'maintainer' }));
    expect(screen.queryByText('espace')).not.toBeInTheDocument();
    expect(api.getEditorAccess).not.toHaveBeenCalled();
  });

  it('Task 26: a member gets the request form under the member intro, never the space, and can ask', async () => {
    vi.mocked(api.getEditorAccess).mockResolvedValue({ verified: false, request: null });
    vi.mocked(api.requestEditorVerification).mockResolvedValue(req);
    wrap(account({ role: 'utilisateur' }));
    expect(await screen.findByText("Vous représentez une maison d'édition ? Demandez l'accès à l'espace édition. L'équipe vérifie chaque demande.")).toBeInTheDocument();
    expect(screen.queryByText('espace')).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Nom de la maison/), 'Maison K');
    await userEvent.click(screen.getByRole('button', { name: 'Demander la vérification' }));
    expect(api.requestEditorVerification).toHaveBeenCalledWith({ houseName: 'Maison K' });
    expect(await screen.findByText('Demande envoyée')).toBeInTheDocument();
  });

  it('Task 26: a member with a pending or rejected request sees that state', async () => {
    vi.mocked(api.getEditorAccess).mockResolvedValue({ verified: false, request: req });
    const { unmount } = wrap(account({ role: 'utilisateur' }));
    expect(await screen.findByText('Demande envoyée')).toBeInTheDocument();
    unmount();
    vi.mocked(api.getEditorAccess).mockResolvedValue({ verified: false, request: { ...req, status: 'rejected', decisionNote: 'Site introuvable' } });
    wrap(account({ role: 'utilisateur' }));
    expect(await screen.findByText(/a été refusée : Site introuvable/)).toBeInTheDocument();
  });

  it('Task 26: an unverified editor does not get the member intro', async () => {
    vi.mocked(api.getEditorAccess).mockResolvedValue({ verified: false, request: null });
    wrap(account({}));
    expect(await screen.findByLabelText(/Nom de la maison/)).toBeInTheDocument();
    expect(screen.queryByText(/Vous représentez une maison/)).not.toBeInTheDocument();
  });

  it('Task 26: a signed-out visitor is sent to the login page, back to /espace-editeur after', async () => {
    wrap(null);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/connexion?redirect=%2Fespace-editeur'));
    expect(screen.queryByText('espace')).not.toBeInTheDocument();
  });

  it('shows the 403 state on a 403, and a retry (not 403) on another terminal error', async () => {
    vi.mocked(api.getEditorAccess).mockRejectedValueOnce({ statusCode: 403, message: 'Forbidden' });
    const { unmount } = wrap(account({}));
    expect(await screen.findByText(/403, accès réservé aux éditeurs vérifiés/)).toBeInTheDocument();
    unmount();
    vi.mocked(api.getEditorAccess).mockRejectedValueOnce({ statusCode: 404, message: 'Not found' });
    wrap(account({}));
    expect(await screen.findByText(/Impossible de charger/)).toBeInTheDocument();
    expect(screen.queryByText(/403/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });

  it('shows the rejection and lets a rejected editor resubmit', async () => {
    vi.mocked(api.getEditorAccess).mockResolvedValue({ verified: false, request: { ...req, status: 'rejected', decisionNote: 'Site introuvable' } });
    vi.mocked(api.requestEditorVerification).mockResolvedValue({ ...req, id: 'r2' });
    wrap(account({}));
    expect(await screen.findByText(/a été refusée : Site introuvable/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Nom de la maison/), 'Maison K');
    await userEvent.click(screen.getByRole('button', { name: 'Demander la vérification' }));
    expect(await screen.findByText('Demande envoyée')).toBeInTheDocument();
  });

  it('trusts the DB flag over a stale session: refreshes the session instead of showing the form', async () => {
    vi.mocked(api.getEditorAccess).mockResolvedValue({ verified: true, request: { ...req, status: 'approved' } });
    wrap(account({ verified: false }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Demander la vérification' })).not.toBeInTheDocument();
  });
});

// « Voir en tant que » of a member on /espace-editeur (final review B-I1): the request form is locked.
describe('EditorGate in « Voir en tant que »', () => {
  const locked = (el: HTMLElement) => {
    expect(el).toBeDisabled();
    expect(el).toHaveAttribute('title', 'Lecture seule');
  };
  it('« Demander la vérification » is locked', async () => {
    vi.mocked(api.getEditorAccess).mockResolvedValue({ verified: false, request: null });
    wrap(account({ role: 'utilisateur', viewAs: { by: 'Awa Admin', until: '2099-01-01T00:00:00.000Z' } }));
    locked(await screen.findByRole('button', { name: 'Demander la vérification' }));
  });
});
