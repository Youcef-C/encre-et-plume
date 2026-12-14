import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SecuritySessions from '../components/security/SecuritySessions';

vi.mock('../lib/api', () => ({
  getSessions: vi.fn(),
  revokeSession: vi.fn(),
  revokeOtherSessions: vi.fn(),
}));

import * as api from '../lib/api';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

const SESSIONS = [
  {
    id: 'jti-1',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120.0',
    ip: '192.168.1.1',
    lastSeenAt: new Date(Date.now() - 60000).toISOString(),
    createdAt: new Date(Date.now() - 86400000).toISOString(),
    current: true,
  },
  {
    id: 'jti-2',
    userAgent: 'Mozilla/5.0 Firefox/118',
    ip: '10.0.0.2',
    lastSeenAt: new Date(Date.now() - 3600000).toISOString(),
    createdAt: new Date(Date.now() - 172800000).toISOString(),
    current: false,
  },
];

describe('SecuritySessions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getSessions).mockResolvedValue({ sessions: SESSIONS });
    vi.mocked(api.revokeSession).mockResolvedValue(undefined);
    vi.mocked(api.revokeOtherSessions).mockResolvedValue(undefined);
  });

  /** P14: the row counts the devices; « Voir » opens the « Sessions actives » modal. */
  async function openModal(user = userEvent.setup()) {
    render(<SecuritySessions />);
    await screen.findByText('2 appareils connectés');
    await user.click(screen.getByRole('button', { name: 'Voir' }));
    return { user, dialog: await screen.findByRole('dialog', { name: 'Sessions actives' }) };
  }

  it('renders loading state initially', () => {
    vi.mocked(api.getSessions).mockReturnValue(new Promise(() => {}));
    render(<SecuritySessions />);
    // No count yet, and « Voir » waits for the list
    expect(screen.queryByText(/appareils? connectés?/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Voir' })).toBeDisabled();
  });

  it('the row counts the connected devices', async () => {
    render(<SecuritySessions />);
    expect(await screen.findByText('2 appareils connectés')).toBeInTheDocument();
  });

  it('flags the current session as « cet appareil »', async () => {
    const { dialog } = await openModal();
    expect(within(dialog).getByText('cet appareil')).toBeInTheDocument();
  });

  it('shows browser, OS and IP (approximate location) per session', async () => {
    const { dialog } = await openModal();
    expect(within(dialog).getByText(partsText('Chrome macOS 192.168.1.1'))).toBeInTheDocument();
    expect(within(dialog).getByText(partsText('Firefox 10.0.0.2'))).toBeInTheDocument();
  });

  it('renders the last activity of the other sessions', async () => {
    const { dialog } = await openModal();
    expect(within(dialog).getByText(/il y a 1 h/i)).toBeInTheDocument();
  });

  it('"Déconnecter" is disabled on the current session row', async () => {
    const { dialog } = await openModal();
    const buttons = within(dialog).getAllByRole('button', { name: /déconnecter la session/i });
    // The current session button should be disabled
    const disabledBtn = buttons.find((b) => (b as HTMLButtonElement).disabled);
    expect(disabledBtn).toBeTruthy();
  });

  it('calls revokeSession and refreshes the list on non-current revoke', async () => {
    // Return full list initially, then filtered list after revoke
    vi.mocked(api.getSessions)
      .mockResolvedValueOnce({ sessions: SESSIONS })
      .mockResolvedValueOnce({ sessions: [SESSIONS[0]] });

    const { user, dialog } = await openModal();
    const buttons = within(dialog).getAllByRole('button', { name: /déconnecter la session/i });
    const activeBtn = buttons.find((b) => !(b as HTMLButtonElement).disabled)!;
    await user.click(activeBtn);

    await waitFor(() => {
      expect(vi.mocked(api.revokeSession)).toHaveBeenCalledWith('jti-2');
    });
    await waitFor(() => {
      expect(vi.mocked(api.getSessions)).toHaveBeenCalledTimes(2);
    });
  });

  it('« Tout déconnecter » calls revokeOtherSessions and reloads the list', async () => {
    vi.mocked(api.getSessions)
      .mockResolvedValueOnce({ sessions: SESSIONS })
      .mockResolvedValueOnce({ sessions: [SESSIONS[0]] });

    const { user, dialog } = await openModal();
    await user.click(within(dialog).getByRole('button', { name: 'Tout déconnecter' }));

    await waitFor(() => {
      expect(vi.mocked(api.revokeOtherSessions)).toHaveBeenCalled();
    });
    expect(await screen.findByText('1 appareil connecté')).toBeInTheDocument();
    // Only the current session is left: nothing more to sign out
    expect(within(dialog).getByRole('button', { name: 'Tout déconnecter' })).toBeDisabled();
  });

  it('« Fermer » closes the modal', async () => {
    const { user, dialog } = await openModal();
    // The header ✕ and the footer button are both named « Fermer »; click the footer one.
    const closers = within(dialog).getAllByRole('button', { name: 'Fermer' });
    await user.click(closers[closers.length - 1]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
