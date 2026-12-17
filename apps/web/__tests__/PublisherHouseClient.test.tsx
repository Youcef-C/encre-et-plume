import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PublisherHouseDto } from '@encre-et-plume/shared';

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  getPublisherHouse: vi.fn(),
  updatePublisherHouse: vi.fn(),
  requestHouseNameChange: vi.fn(),
  cancelHouseNameChange: vi.fn(),
}));
// The F-10 upload itself is UploadControl's (tested there): here a button stands for « a logo upload reached ready ».
vi.mock('../components/UploadControl', () => ({
  default: ({ kind, label, onUploaded }: { kind: string; label: string; onUploaded: (m: { id: string; kind: string; variants: { web: string } }) => void }) => (
    <button type="button" data-kind={kind} onClick={() => onUploaded({ id: 'm1', kind, variants: { web: 'https://cdn/logo.webp' } })}>
      {label}
    </button>
  ),
}));

import * as api from '../lib/api';
import PublisherHouseClient from '../components/espace-editeur/PublisherHouseClient';
import { SessionContext } from '../lib/session';

const house = (over: Partial<PublisherHouseDto> = {}): PublisherHouseDto => ({
  name: 'Maison Kodama', website: null, description: null, logoUrl: null, pendingName: null, pendingNameAt: null, ...over,
});
const ok = (over: Partial<PublisherHouseDto> = {}) => Promise.resolve({ house: house(over) });

beforeEach(() => {
  vi.mocked(api.getPublisherHouse).mockReset().mockImplementation(() => ok());
  vi.mocked(api.updatePublisherHouse).mockReset();
  vi.mocked(api.requestHouseNameChange).mockReset();
  vi.mocked(api.cancelHouseNameChange).mockReset();
});

describe('PublisherHouseClient « Ma maison » (Task 35)', () => {
  it('shows the house: its name, site, presentation with a counter, and the logo control', async () => {
    vi.mocked(api.getPublisherHouse).mockImplementation(() => ok({ website: 'https://kodama.fr', description: 'Seinen.', logoUrl: 'https://cdn/old.webp' }));
    render(<PublisherHouseClient />);
    expect(await screen.findByRole('heading', { level: 2, name: 'Ma maison' })).toBeInTheDocument();
    expect(screen.getByLabelText('Nom de la maison')).toHaveValue('Maison Kodama');
    expect(screen.getByLabelText('Site web')).toHaveValue('https://kodama.fr');
    expect(screen.getByLabelText('Présentation')).toHaveValue('Seinen.');
    expect(screen.getByLabelText('Présentation')).toHaveAttribute('maxLength', '600');
    expect(screen.getByText('7 / 600')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Logo' })).toHaveAttribute('data-kind', 'house_logo');
    expect(screen.getByRole('button', { name: 'Retirer le logo' })).toBeInTheDocument();
  });

  it('saves the site and the presentation directly, with a toast', async () => {
    const user = userEvent.setup();
    vi.mocked(api.updatePublisherHouse).mockImplementation(() => ok({ website: 'https://kodama.fr', description: 'Manga d’auteur.' }));
    render(<PublisherHouseClient />);
    await user.type(await screen.findByLabelText('Site web'), 'https://kodama.fr');
    await user.type(screen.getByLabelText('Présentation'), 'Manga d’auteur.');
    expect(screen.getByText('15 / 600')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(api.updatePublisherHouse).toHaveBeenCalledWith({ website: 'https://kodama.fr', description: 'Manga d’auteur.' });
    expect(await screen.findByRole('status')).toHaveTextContent('Maison enregistrée.');
  });

  it('an empty site or presentation is sent as none; a site that is not https is refused before sending', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getPublisherHouse).mockImplementation(() => ok({ website: 'https://kodama.fr', description: 'Seinen.' }));
    vi.mocked(api.updatePublisherHouse).mockImplementation(() => ok());
    render(<PublisherHouseClient />);
    const site = await screen.findByLabelText('Site web');
    await user.clear(site);
    await user.type(site, 'http://kodama.fr');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Le site doit commencer par https://');
    expect(site).toHaveAttribute('aria-invalid', 'true');
    expect(api.updatePublisherHouse).not.toHaveBeenCalled();
    await user.clear(site);
    await user.clear(screen.getByLabelText('Présentation'));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(api.updatePublisherHouse).toHaveBeenCalledWith({ website: null, description: null });
  });

  it('a new name is a request to the administration: the banner shows it until decided, and it can be cancelled', async () => {
    const user = userEvent.setup();
    vi.mocked(api.requestHouseNameChange).mockImplementation(() => ok({ pendingName: 'Kodama Manga', pendingNameAt: '2026-12-17T10:00:00.000Z' }));
    vi.mocked(api.cancelHouseNameChange).mockImplementation(() => ok());
    render(<PublisherHouseClient />);
    const name = await screen.findByLabelText('Nom de la maison');
    expect(screen.getByRole('button', { name: 'Demander le changement' })).toBeDisabled(); // the current name is no change
    await user.clear(name);
    await user.type(name, 'Kodama Manga');
    await user.click(screen.getByRole('button', { name: 'Demander le changement' }));
    expect(api.requestHouseNameChange).toHaveBeenCalledWith('Kodama Manga');
    expect(api.updatePublisherHouse).not.toHaveBeenCalled(); // a name never saves directly
    expect(await screen.findByText("En attente de validation par l'administration : Kodama Manga")).toBeInTheDocument();
    expect(screen.getByLabelText('Nom de la maison')).toHaveValue('Maison Kodama'); // the name stays until decided
    expect(screen.getByLabelText('Nom de la maison')).toHaveAttribute('readonly');

    await user.click(screen.getByRole('button', { name: 'Annuler la demande' }));
    expect(api.cancelHouseNameChange).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText(/En attente de validation/)).toBeNull());
    expect(screen.getByRole('status')).toHaveTextContent('Demande annulée.');
  });

  it('a waiting name loaded from the server shows the banner at once', async () => {
    vi.mocked(api.getPublisherHouse).mockImplementation(() => ok({ pendingName: 'Kodama Manga', pendingNameAt: '2026-12-17T10:00:00.000Z' }));
    render(<PublisherHouseClient />);
    expect(await screen.findByText("En attente de validation par l'administration : Kodama Manga")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Demander le changement' })).toBeNull();
  });

  it('a refused request (server message) is shown, nothing changes', async () => {
    const user = userEvent.setup();
    vi.mocked(api.requestHouseNameChange).mockRejectedValue({ statusCode: 400, message: "C'est déjà le nom de votre maison." });
    render(<PublisherHouseClient />);
    const name = await screen.findByLabelText('Nom de la maison');
    await user.type(name, ' ');
    await user.type(name, 'bis');
    await user.click(screen.getByRole('button', { name: 'Demander le changement' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("C'est déjà le nom de votre maison.");
  });

  it('the logo saves as soon as its upload is ready; « Retirer le logo » removes it', async () => {
    const user = userEvent.setup();
    vi.mocked(api.updatePublisherHouse).mockImplementationOnce(() => ok({ logoUrl: 'https://cdn/logo.webp' })).mockImplementationOnce(() => ok({ logoUrl: null }));
    render(<PublisherHouseClient />);
    expect(await screen.findByRole('button', { name: 'Logo' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retirer le logo' })).toBeNull(); // no logo yet
    await user.click(screen.getByRole('button', { name: 'Logo' }));
    expect(api.updatePublisherHouse).toHaveBeenCalledWith({ logoMediaId: 'm1' });
    expect(await screen.findByRole('status')).toHaveTextContent('Logo enregistré.');
    // Two steps, like the avatar's « Retirer »: the first click only asks.
    await user.click(screen.getByRole('button', { name: 'Retirer le logo' }));
    expect(api.updatePublisherHouse).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Retirer le logo ?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Non' }));
    expect(screen.queryByText('Retirer le logo ?')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Retirer le logo' }));
    await user.click(screen.getByRole('button', { name: 'Oui, retirer' }));
    expect(api.updatePublisherHouse).toHaveBeenLastCalledWith({ logoMediaId: null });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Logo retiré.'));
    expect(screen.queryByRole('button', { name: 'Retirer le logo' })).toBeNull();
  });

  it('saving the site keeps a typed new name that was not sent yet', async () => {
    const user = userEvent.setup();
    vi.mocked(api.updatePublisherHouse).mockImplementation(() => ok({ website: 'https://kodama.fr' }));
    render(<PublisherHouseClient />);
    const name = await screen.findByLabelText('Nom de la maison');
    await user.clear(name);
    await user.type(name, 'Maison Neuve');
    await user.type(screen.getByLabelText('Site web'), 'https://kodama.fr');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Maison enregistrée.');
    expect(screen.getByLabelText('Nom de la maison')).toHaveValue('Maison Neuve');
  });

  it('an admin, who has no house, is told so', async () => {
    vi.mocked(api.getPublisherHouse).mockResolvedValue({ house: null });
    render(<PublisherHouseClient />);
    expect(await screen.findByText("Les comptes admin n'ont pas de maison.")).toBeInTheDocument();
    expect(screen.queryByLabelText('Nom de la maison')).toBeNull();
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

describe('« Ma maison » in « Voir en tant que »', () => {
  it('locks the name request, its cancel, the save and the logo removal', async () => {
    vi.mocked(api.getPublisherHouse).mockImplementation(() => ok({ logoUrl: 'https://cdn/old.webp' }));
    const { unmount } = viewingAs(<PublisherHouseClient />);
    locked(await screen.findByRole('button', { name: 'Demander le changement' }));
    locked(screen.getByRole('button', { name: 'Enregistrer' }));
    locked(screen.getByRole('button', { name: 'Retirer le logo' }));
    unmount();
    vi.mocked(api.getPublisherHouse).mockImplementation(() => ok({ pendingName: 'Maison Neuve' }));
    viewingAs(<PublisherHouseClient />);
    locked(await screen.findByRole('button', { name: 'Annuler la demande' }));
  });
});
