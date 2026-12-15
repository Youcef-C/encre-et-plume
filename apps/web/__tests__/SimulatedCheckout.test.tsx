import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('../lib/api', () => ({ paySimulated: vi.fn() }));

import * as api from '../lib/api';
import SimulatedCheckout from '../components/soutien/SimulatedCheckout';

const PARAMS = {
  session: 'cs_sim_1',
  montant: '1200',
  libelle: 'Mécène (Lames de Brume)',
  ok: '/soutenir/oeuvre/lames-de-brume?paiement=ok',
  annule: '/soutenir/oeuvre/lames-de-brume?paiement=annule',
};

describe('SimulatedCheckout (MR-1 « paiement simulé », no provider key)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('is clearly marked as a simulation and summarises the subscription', () => {
    render(<SimulatedCheckout {...PARAMS} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Paiement simulé' })).toBeInTheDocument();
    expect(screen.getByText(/aucun paiement réel/)).toBeInTheDocument();
    expect(screen.getByText('Mécène (Lames de Brume)')).toBeInTheDocument();
    expect(screen.getByText('12 € par mois')).toBeInTheDocument();
  });

  it('MR-3: a one-off donation checkout says so, never « par mois »', () => {
    render(<SimulatedCheckout {...PARAMS} montant="2000" libelle="Soutien libre (Lames de Brume)" frequence="unique" />);
    expect(screen.getByText('20 €, paiement unique')).toBeInTheDocument();
    expect(screen.queryByText(/par mois/)).not.toBeInTheDocument();
  });

  it('« Simuler le paiement » confirms through the API, then returns to the support page', async () => {
    vi.mocked(api.paySimulated).mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<SimulatedCheckout {...PARAMS} />);
    await user.click(screen.getByRole('button', { name: 'Simuler le paiement' }));
    expect(api.paySimulated).toHaveBeenCalledWith('cs_sim_1');
    expect(push).toHaveBeenCalledWith('/soutenir/oeuvre/lames-de-brume?paiement=ok');
  });

  it('« Annuler » returns without paying', async () => {
    const user = userEvent.setup();
    render(<SimulatedCheckout {...PARAMS} />);
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(api.paySimulated).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith('/soutenir/oeuvre/lames-de-brume?paiement=annule');
  });

  it('an API failure is shown, and the page stays', async () => {
    vi.mocked(api.paySimulated).mockRejectedValue({ statusCode: 409, message: 'Ce paiement a déjà été effectué.' });
    const user = userEvent.setup();
    render(<SimulatedCheckout {...PARAMS} />);
    await user.click(screen.getByRole('button', { name: 'Simuler le paiement' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ce paiement a déjà été effectué.');
    expect(push).not.toHaveBeenCalled();
  });

  it('never follows an off-site return address', async () => {
    const user = userEvent.setup();
    render(<SimulatedCheckout {...PARAMS} annule="//evil.example/phish" ok="https://evil.example" />);
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(push).toHaveBeenCalledWith('/');
  });
});
