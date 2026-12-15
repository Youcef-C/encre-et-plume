import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary } from '@encre-et-plume/shared';
import ShareModal from '../components/ShareModal';

vi.mock('../lib/api', () => ({
  getShare: vi.fn(),
  createConversation: vi.fn(),
  sendMessage: vi.fn(),
  searchAccounts: vi.fn().mockResolvedValue({ items: [{ id: 'u1', name: 'Théo M.', slug: 't', avatarUrl: null, isContact: true }] }),
}));
import { getShare, createConversation, sendMessage, searchAccounts } from '../lib/api';

const meta = { url: 'http://x/oeuvre/kuro', title: 'Kuro', description: 'd', imageUrl: null };
const account = { id: 'me', displayName: 'Moi' } as unknown as AccountSummary;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getShare).mockResolvedValue(meta);
});

describe('ShareModal', () => {
  it('shows the public link and confirms the copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<ShareModal targetType="work" targetId="w1" account={null} onClose={() => {}} />);
    expect(await screen.findByLabelText('Lien public')).toHaveValue(meta.url);
    await userEvent.click(screen.getByRole('button', { name: 'Copier' }));
    expect(writeText).toHaveBeenCalledWith(meta.url);
    expect(await screen.findByText('Lien copié')).toBeInTheDocument();
  });

  it('prompts signed-out visitors to sign in for the DM share', async () => {
    render(<ShareModal targetType="work" targetId="w1" account={null} onClose={() => {}} />);
    expect(await screen.findByRole('link', { name: /Se connecter/ })).toHaveAttribute('href', '/connexion');
  });

  it('reports an error when the link cannot be generated', async () => {
    vi.mocked(getShare).mockRejectedValue(new Error('x'));
    render(<ShareModal targetType="work" targetId="w1" account={null} onClose={() => {}} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de générer le lien');
  });

  it('sends the link to each picked contact through the messaging contracts', async () => {
    vi.mocked(createConversation).mockResolvedValue({ id: 'c1' } as never);
    vi.mocked(sendMessage).mockResolvedValue({} as never);
    render(<ShareModal targetType="work" targetId="w1" account={account} onClose={() => {}} />);
    await userEvent.click(await screen.findByRole('option', { name: /Théo M\./ }));
    await userEvent.type(screen.getByLabelText(/Note/), 'Regarde');
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith('c1', { body: `Regarde\n${meta.url}`, share: { targetType: 'work', targetId: 'w1' } }));
    expect(createConversation).toHaveBeenCalledWith({ participantId: 'u1' });
    expect(await screen.findByText('Envoyé à Théo M.')).toBeInTheDocument();
  });

  it('retries only the failed recipient and keeps earlier successes', async () => {
    vi.mocked(searchAccounts).mockResolvedValue({
      items: [
        { id: 'u1', name: 'Alex', slug: 'a1', avatarUrl: null, isContact: true },
        { id: 'u2', name: 'Alex', slug: 'a2', avatarUrl: null, isContact: true },
      ],
    } as never);
    vi.mocked(createConversation).mockImplementation((async ({ participantId }: { participantId: string }) => ({ id: `c-${participantId}` })) as never);
    vi.mocked(sendMessage).mockImplementation((async (cid: string) => {
      if (cid === 'c-u2' && vi.mocked(sendMessage).mock.calls.length === 2) throw new Error('boom');
      return {};
    }) as never);
    render(<ShareModal targetType="work" targetId="w1" account={account} onClose={() => {}} />);
    const opts = await screen.findAllByRole('option', { name: /Alex/ });
    await userEvent.click(opts[0]!);
    await userEvent.click((await screen.findAllByRole('option', { name: /Alex/ }))[0]!);
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(await screen.findByText(/Échec de l'envoi à Alex/)).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').filter((li) => li.textContent?.includes('Alex'))).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(3));
    expect(vi.mocked(createConversation).mock.calls.map((c) => c[0])).toEqual([
      { participantId: 'u1' }, { participantId: 'u2' }, { participantId: 'u2' },
    ]);
    expect(await screen.findByText('Envoyé à Alex, Alex')).toBeInTheDocument();
  });

  it('shows a fallback when the clipboard refuses', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('no')) }, configurable: true });
    render(<ShareModal targetType="work" targetId="w1" account={null} onClose={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Copier' }));
    expect(await screen.findByText(/Copie impossible/)).toBeInTheDocument();
  });
});
