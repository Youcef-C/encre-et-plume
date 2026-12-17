import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../lib/api', () => ({ getEditorAccess: vi.fn() }));
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import * as api from '../lib/api';
import MaisonEditionSettings from '../components/settings/MaisonEditionSettings';

const req = { id: 'r1', houseName: 'Maison K', website: null, message: null, createdAt: '2026-12-14T10:00:00.000Z', decidedAt: null, decisionNote: null };

beforeEach(() => vi.clearAllMocks());

describe('MaisonEditionSettings (Task 26)', () => {
  it('links a member to the request form on the publisher space', async () => {
    vi.mocked(api.getEditorAccess).mockResolvedValue({ verified: false, request: null });
    render(<MaisonEditionSettings />);
    expect(await screen.findByRole('link', { name: "Demander l'accès à l'espace édition" })).toHaveAttribute('href', '/espace-editeur');
  });

  it('a rejected request still offers a new one', async () => {
    vi.mocked(api.getEditorAccess).mockResolvedValue({ verified: false, request: { ...req, status: 'rejected' } });
    render(<MaisonEditionSettings />);
    expect(await screen.findByRole('link', { name: "Demander l'accès à l'espace édition" })).toBeInTheDocument();
  });

  it('says a pending request is being reviewed, instead of the link', async () => {
    vi.mocked(api.getEditorAccess).mockResolvedValue({ verified: false, request: { ...req, status: 'pending' } });
    render(<MaisonEditionSettings />);
    expect(await screen.findByText("Votre demande d'accès à l'espace édition est en cours d'examen.")).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
