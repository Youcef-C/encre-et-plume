// DR-6 FE-5 + PUB-2 — the illustration's comment section hosts the shared thread.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AccountSummary } from '@encre-et-plume/shared';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, getComments: vi.fn().mockResolvedValue({ items: [], total: 0, nextCursor: null, allowComments: true }) };
});

import * as api from '../lib/api';
import IllustrationComments from '../components/illustration/IllustrationComments';

const account = { id: 'a1', displayName: 'Camille' } as AccountSummary;

describe('IllustrationComments (DR-6 FE-5, PUB-2)', () => {
  it('shows the header and the empty state, composer kept for a member', async () => {
    render(<IllustrationComments illustrationId="i1" account={account} />);
    expect(screen.getByRole('heading', { level: 2, name: /Commentaires/ })).toBeInTheDocument();
    expect(await screen.findByText(/Aucun commentaire pour le moment/)).toBeInTheDocument();
    expect(screen.getByLabelText('Ajouter un commentaire')).toBeInTheDocument();
    expect(api.getComments).toHaveBeenCalledWith('illustration', 'i1', undefined);
  });

  it('a visitor gets a sign-in prompt instead of the composer', async () => {
    render(<IllustrationComments illustrationId="i1" account={null} />);
    expect(await screen.findByRole('link', { name: 'Connectez-vous' })).toHaveAttribute('href', '/connexion');
    expect(screen.queryByLabelText('Ajouter un commentaire')).not.toBeInTheDocument();
  });
});
