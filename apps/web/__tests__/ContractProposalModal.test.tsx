import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CreateContractResponse } from '@encre-et-plume/shared';

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  proposeContract: vi.fn(),
  getTalentWorks: vi.fn().mockResolvedValue({ items: [] }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import * as api from '../lib/api';
import ContractProposalModal from '../components/contrats/ContractProposalModal';
import { SessionContext } from '../lib/session';

const talent = { creatorId: 't1', name: 'Yuki Moreau' };
const sent = (over: Partial<CreateContractResponse> = {}) => ({ id: 'c1', conversationId: 'conv-1', ...over }) as CreateContractResponse;

function open(onClose = vi.fn()) {
  render(<ContractProposalModal talent={talent} onClose={onClose} />);
  return { onClose, dialog: screen.getByRole('dialog', { name: 'Proposition de contrat, Yuki Moreau' }) };
}

beforeEach(() => {
  vi.mocked(api.proposeContract).mockReset();
});

describe('ContractProposalModal (PE-4)', () => {
  it('keeps « Envoyer la proposition » disabled until the scope and a money term are present', async () => {
    const user = userEvent.setup();
    open();
    const send = screen.getByRole('button', { name: 'Envoyer la proposition' });
    expect(send).toBeDisabled();
    await user.type(screen.getByLabelText('Objet du contrat'), 'Les Marées, tomes 1 à 3');
    expect(send).toBeDisabled();
    await user.type(screen.getByLabelText("Droits d'auteur (%)"), '8,55');
    expect(send).toBeEnabled(); // two decimals are fine (no float rounding trap)
    await user.clear(screen.getByLabelText("Droits d'auteur (%)"));
    await user.type(screen.getByLabelText('Montant garanti (€)'), '3 000');
    expect(send).toBeEnabled(); // a grouped amount reads as 3000
  });

  it('flags an invalid amount inline and keeps the submit disabled', async () => {
    const user = userEvent.setup();
    open();
    await user.type(screen.getByLabelText('Objet du contrat'), 'Les Marées');
    await user.type(screen.getByLabelText('Montant garanti (€)'), '12,5');
    expect(screen.getByLabelText('Montant garanti (€)')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Un montant en euros entiers.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Envoyer la proposition' })).toBeDisabled();
  });

  it('sends the terms (euros to cents, decimal comma), shows the sending state, then the confirmation', async () => {
    const user = userEvent.setup();
    let resolve!: (v: CreateContractResponse) => void;
    vi.mocked(api.proposeContract).mockReturnValue(new Promise((r) => { resolve = r; }));
    open();
    await user.type(screen.getByLabelText('Objet du contrat'), '  Les Marées, tomes 1 à 3 ');
    await user.type(screen.getByLabelText('Montant garanti (€)'), '3000');
    await user.type(screen.getByLabelText("Droits d'auteur (%)"), '8,5');
    await user.type(screen.getByLabelText('Message'), 'Votre trait nous parle.');
    await user.click(screen.getByRole('button', { name: 'Envoyer la proposition' }));
    expect(api.proposeContract).toHaveBeenCalledWith({
      talentId: 't1',
      terms: { scope: 'Les Marées, tomes 1 à 3', contractType: 'edition', amountCents: 300000, royaltyPct: 8.5, message: 'Votre trait nous parle.' },
    });
    expect(screen.getByRole('button', { name: 'Envoi…' })).toBeDisabled();
    resolve(sent());
    expect(await screen.findByText('Proposition envoyée à Yuki Moreau.')).toBeInTheDocument();
    expect(screen.getByText('Elle a aussi été postée dans votre conversation.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Voir les contrats' })).toHaveAttribute('href', '/espace-editeur/contrats');
  });

  it('says so, neutrally, when it could not be posted in a conversation', async () => {
    const user = userEvent.setup();
    vi.mocked(api.proposeContract).mockResolvedValue(sent({ conversationId: null }));
    open();
    await user.type(screen.getByLabelText('Objet du contrat'), 'Les Marées');
    await user.type(screen.getByLabelText('Montant garanti (€)'), '3000');
    await user.click(screen.getByRole('button', { name: 'Envoyer la proposition' }));
    expect(await screen.findByText(/pas pu être postée dans une conversation/)).toBeInTheDocument();
  });

  it('on failure stays open with the inline error and the server reason', async () => {
    const user = userEvent.setup();
    vi.mocked(api.proposeContract).mockRejectedValue({ statusCode: 409, message: 'Une proposition est déjà en cours avec cette personne.' });
    const { onClose } = open();
    await user.type(screen.getByLabelText('Objet du contrat'), 'Les Marées');
    await user.type(screen.getByLabelText('Montant garanti (€)'), '3000');
    await user.click(screen.getByRole('button', { name: 'Envoyer la proposition' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Échec de l'envoi de la proposition. Une proposition est déjà en cours avec cette personne.");
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Envoyer la proposition' })).toBeEnabled());
  });

  it('after a failed send, focus stays in the dialog: Escape closes it and Shift+Tab does not leave it', async () => {
    const user = userEvent.setup();
    vi.mocked(api.proposeContract).mockRejectedValue({ statusCode: 500, message: 'Erreur' });
    const onClose = vi.fn();
    render(<><button type="button">Dehors</button><ContractProposalModal talent={talent} onClose={onClose} /></>);
    const dialog = screen.getByRole('dialog', { name: 'Proposition de contrat, Yuki Moreau' });
    await user.type(screen.getByLabelText('Objet du contrat'), 'Les Marées');
    await user.type(screen.getByLabelText('Montant garanti (€)'), '3000');
    await user.click(screen.getByRole('button', { name: 'Envoyer la proposition' }));
    await screen.findByRole('alert');
    expect(document.activeElement).toBe(dialog);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.tab({ shift: true });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(document.activeElement).not.toBe(dialog);
  });

  it('is a labelled modal dialog dismissible with Esc and Annuler', async () => {
    const user = userEvent.setup();
    const { onClose, dialog } = open();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('ContractProposalModal, the bound title (CS-11)', () => {
  it("ties the proposal to one of the talent's public works, whose whole group will sign", async () => {
    const user = userEvent.setup();
    vi.mocked(api.getTalentWorks).mockResolvedValue({ items: [{ id: 'w1', title: 'Les Marées', image: null }] });
    vi.mocked(api.proposeContract).mockResolvedValue(sent());
    open();
    expect(api.getTalentWorks).toHaveBeenCalledWith('t1');
    await user.click(await screen.findByRole('combobox', { name: 'Œuvre concernée' }));
    await user.click(screen.getByRole('option', { name: 'Les Marées' }));
    expect(screen.getByText("Si l'œuvre est partagée, chaque membre de son groupe signe aussi.")).toBeInTheDocument();
    await user.type(screen.getByLabelText('Objet du contrat'), 'Les Marées, tomes 1 à 3');
    await user.type(screen.getByLabelText("Droits d'auteur (%)"), '8');
    await user.click(screen.getByRole('button', { name: 'Envoyer la proposition' }));
    expect(api.proposeContract).toHaveBeenCalledWith(expect.objectContaining({ talentId: 't1', workId: 'w1' }));
  });
});

describe('ContractProposalModal in « Voir en tant que »', () => {
  it('« Envoyer la proposition » is locked', () => {
    render(
      <SessionContext.Provider value={{ account: { viewAs: { by: 'Awa Admin', until: '2099-01-01T00:00:00.000Z' } } as never, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <ContractProposalModal talent={talent} onClose={vi.fn()} />
      </SessionContext.Provider>,
    );
    const send = screen.getByRole('button', { name: 'Envoyer la proposition' });
    expect(send).toBeDisabled();
    expect(send).toHaveAttribute('title', 'Lecture seule');
  });
});
