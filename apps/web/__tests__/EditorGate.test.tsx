import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import { RoleSimulationProvider } from '../lib/role';

vi.mock('../lib/api', () => ({ getEditorAccess: vi.fn(), requestEditorVerification: vi.fn() }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
vi.mock('next/navigation', () => ({ usePathname: () => '/espace-editeur' }));

import * as api from '../lib/api';
import EditorGate from '../components/espace-editeur/EditorGate';

const account = (over: Partial<AccountSummary>): AccountSummary => ({
  id: 'a1', displayName: 'Maison K', email: 'k@example.com', role: 'editor', verified: false, emailVerified: true,
  slug: 'k', avatar: null, createdAt: new Date().toISOString(), preferences: { theme: 'system', dmPolicy: 'requests' },
  needsCguReconsent: false, onboarded: true, isAdult: true, ...over,
});
const wrap = (a: AccountSummary) =>
  render(
    <SessionContext.Provider value={{ account: a, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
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

  it('keeps hiding the space (404) from a non-editor', () => {
    wrap(account({ role: 'utilisateur' }));
    expect(screen.queryByText('espace')).not.toBeInTheDocument();
    expect(api.getEditorAccess).not.toHaveBeenCalled();
  });
});
