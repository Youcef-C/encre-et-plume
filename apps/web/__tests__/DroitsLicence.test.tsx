import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RIGHTS_DEFAULT_CLAUSES, type RightsResponse } from '@encre-et-plume/shared';

// CS-11 « Droits & licence » (Gérer le groupe › Rôles & droits): the terms read as a document, one consent row per
// member, the member's own « J'accepte » + confirm, and the leadership's edit with the reset warning.
vi.mock('../lib/api', () => ({ getRights: vi.fn(), updateRights: vi.fn(), consentRights: vi.fn(), getRightsVersions: vi.fn() }));

import * as api from '../lib/api';
import DroitsLicence from '../components/projet/DroitsLicence';

const rights = (over: Partial<RightsResponse> = {}): RightsResponse => ({
  agreement: {
    version: 2,
    ownershipModel: 'equal',
    soleOwner: null,
    clauses: { ...RIGHTS_DEFAULT_CLAUSES, concours: false },
    notes: 'Les personnages restent communs.',
    updatedAt: '2026-12-01T10:00:00.000Z',
    updatedBy: 'Camille Roux',
  },
  members: [
    { accountId: 'acc-me', name: 'Camille Roux', avatar: null, acceptedAt: '2026-12-02T10:00:00.000Z', former: false, required: true },
    { accountId: 'acc-yuki', name: 'Yuki Moreau', avatar: null, acceptedAt: null, former: false, required: true },
  ],
  solo: false,
  complete: false,
  viewer: { canEdit: false, accepted: false, former: false },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getRights).mockResolvedValue(rights());
});

describe('CS-11 Droits & licence', () => {
  it('reads as a document: ownership, every clause with its state in words, one consent row per member', async () => {
    const { container } = render(<DroitsLicence slug="lames-de-brume" />);
    const section = await screen.findByRole('region', { name: 'Droits & licence' });
    expect(within(section).getByText('Copropriété à parts égales')).toBeInTheDocument();
    expect(within(section).getByText('Les personnages restent communs.')).toBeInTheDocument();
    const clauses = within(section).getByRole('list', { name: 'Licence de publication' });
    expect(within(clauses).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Publication sur Encre & Plume : autorisé',
      'Extraits pour la promotion : autorisé',
      'Participation aux concours : non autorisé',
      "Visibilité dans l'espace éditeurs : autorisé",
    ]);
    const consents = within(section).getByRole('list', { name: 'Consentements' });
    expect(within(consents).getByText('Accepté le 2 décembre 2026')).toBeInTheDocument();
    expect(within(consents).getByText('En attente')).toBeInTheDocument();
    expect(within(section).getByText('1 acceptation en attente')).toBeInTheDocument();
    // Attribution is never negotiable here.
    expect(within(section).getByText(/ne touche pas aux crédits/)).toBeInTheDocument();
    expect(container.textContent ?? '').not.toMatch(/[✓✔✅✕✖❌✗—·]/);
  });

  it("the member accepts from their own session: « J'accepte » then confirm, for the version read", async () => {
    vi.mocked(api.consentRights).mockResolvedValue(rights({ viewer: { canEdit: false, accepted: true, former: false } }));
    render(<DroitsLicence slug="lames-de-brume" />);
    const confirm = await screen.findByRole('button', { name: 'Confirmer mon accord' });
    expect(confirm).toBeDisabled();
    await userEvent.click(screen.getByLabelText("J'accepte les termes ci-dessus"));
    await userEvent.click(confirm);
    expect(api.consentRights).toHaveBeenCalledWith('lames-de-brume', 2);
    expect(await screen.findByText('Vous avez accepté ces termes.')).toBeInTheDocument();
  });

  it('a complete agreement reads « Accord complet » and asks nothing', async () => {
    vi.mocked(api.getRights).mockResolvedValue(rights({ complete: true, viewer: { canEdit: false, accepted: true, former: false } }));
    render(<DroitsLicence slug="lames-de-brume" />);
    expect(await screen.findByText('Accord complet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirmer mon accord' })).toBeNull();
  });

  it('the leadership edits the terms; saving warns that every consent goes back to « En attente »', async () => {
    vi.mocked(api.getRights).mockResolvedValue(rights({ viewer: { canEdit: true, accepted: true, former: false } }));
    vi.mocked(api.updateRights).mockResolvedValue(rights({ viewer: { canEdit: true, accepted: false, former: false } }));
    render(<DroitsLicence slug="lames-de-brume" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Modifier les termes' }));
    expect(screen.getByLabelText('Publication sur Encre & Plume')).toBeDisabled();
    await userEvent.click(screen.getByLabelText('Participation aux concours'));
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les termes' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('En attente');
    expect(api.updateRights).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(api.updateRights).toHaveBeenCalledWith('lames-de-brume', {
      ownershipModel: 'equal',
      soleOwnerId: null,
      clauses: { ...RIGHTS_DEFAULT_CLAUSES, concours: true },
      notes: 'Les personnages restent communs.',
    });
  });

  it('no agreement yet: the leadership is offered the default terms to propose', async () => {
    vi.mocked(api.getRights).mockResolvedValue(rights({ agreement: null, viewer: { canEdit: true, accepted: false, former: false } }));
    vi.mocked(api.updateRights).mockResolvedValue(rights());
    render(<DroitsLicence slug="lames-de-brume" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Proposer ces termes' }));
    expect(api.updateRights).toHaveBeenCalledWith('lames-de-brume', { ownershipModel: 'equal', soleOwnerId: null, clauses: RIGHTS_DEFAULT_CLAUSES, notes: null });
  });

  it('no agreement yet, for a member: says the leadership has not proposed terms', async () => {
    vi.mocked(api.getRights).mockResolvedValue(rights({ agreement: null }));
    render(<DroitsLicence slug="lames-de-brume" />);
    expect(await screen.findByText("La direction du groupe n'a pas encore proposé de termes.")).toBeInTheDocument();
  });

  it('a solo project: acceptance is implicit at the first publication', async () => {
    vi.mocked(api.getRights).mockResolvedValue(rights({ agreement: null, solo: true, complete: true, members: [rights().members[0]!] }));
    render(<DroitsLicence slug="lames-de-brume" />);
    expect(await screen.findByText(/votre accord est implicite à la première publication/)).toBeInTheDocument();
  });

  it('a former co-author is listed apart, « Non requis » when the terms only grant more; viewing as one shows why they still count', async () => {
    const lea = { accountId: 'acc-lea', name: 'Léa Martin', avatar: null, acceptedAt: null, former: true, required: false };
    vi.mocked(api.getRights).mockResolvedValue(rights({ members: [...rights().members, lea], viewer: { canEdit: false, accepted: false, former: true } }));
    render(<DroitsLicence slug="lames-de-brume" />);
    const consents = await screen.findByRole('list', { name: 'Consentements' });
    const row = within(consents).getByText('Léa Martin').closest('li')!;
    expect(row).toHaveTextContent('a quitté le groupe');
    expect(row).toHaveTextContent('Non requis');
    expect(screen.getByText('1 acceptation en attente')).toBeInTheDocument(); // Léa is not counted
    expect(screen.getByText(/vous restez titulaire des droits/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Modifier les termes' })).toBeNull();
  });

  it('CS-11 (owner 2026-12-15): an erased co-author is listed as a part owner, never asked; not offered as sole owner', async () => {
    const user = userEvent.setup();
    const gone = { accountId: 'acc-gone', name: 'Utilisateur supprimé', avatar: null, acceptedAt: null, former: true, required: false, erased: true };
    vi.mocked(api.getRights).mockResolvedValue(rights({ members: [...rights().members, gone], viewer: { canEdit: true, accepted: true, former: false } }));
    render(<DroitsLicence slug="lames-de-brume" />);
    const consents = await screen.findByRole('list', { name: 'Consentements' });
    const row = within(consents).getByText('Utilisateur supprimé').closest('li')!;
    expect(row).toHaveTextContent("Compte supprimé : sa part reste inscrite, son accord n'est pas demandé");
    expect(row).not.toHaveTextContent('a quitté le groupe');
    expect(screen.getByText('1 acceptation en attente')).toBeInTheDocument(); // not counted
    await user.click(screen.getByRole('button', { name: 'Modifier les termes' }));
    await user.click(screen.getByRole('combobox', { name: 'Modèle de propriété' }));
    await user.click(screen.getByRole('option', { name: 'Propriétaire unique' }));
    await user.click(screen.getByRole('combobox', { name: 'Personne propriétaire' }));
    expect(screen.queryByRole('option', { name: 'Utilisateur supprimé' })).toBeNull();
  });

  it('a solo project with an erased co-author: implicit acceptance, and the erased part still listed', async () => {
    const gone = { accountId: 'acc-gone', name: 'Utilisateur supprimé', avatar: null, acceptedAt: null, former: true, required: false, erased: true };
    vi.mocked(api.getRights).mockResolvedValue(rights({ solo: true, complete: true, members: [rights().members[0]!, gone] }));
    render(<DroitsLicence slug="lames-de-brume" />);
    expect(await screen.findByText(/votre accord est implicite à la première publication/)).toBeInTheDocument();
    const consents = screen.getByRole('list', { name: 'Consentements' });
    expect(within(consents).getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('Utilisateur supprimé')]);
  });

  it('the version history loads on demand, newest first, with who accepted each version, paged', async () => {
    const version = (n: number) => ({ ...rights().agreement!, version: n, consents: [{ name: 'Camille Roux', acceptedAt: '2026-12-02T10:00:00.000Z' }] });
    vi.mocked(api.getRightsVersions).mockResolvedValueOnce({ items: [version(2)], nextBefore: 2 }).mockResolvedValueOnce({ items: [version(1)], nextBefore: null });
    render(<DroitsLicence slug="lames-de-brume" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Historique des versions' }));
    const list = await screen.findByRole('list', { name: 'Historique des versions' });
    expect(list).toHaveTextContent('Version 2');
    expect(list).toHaveTextContent('retiré : participation aux concours');
    expect(list).toHaveTextContent('Acceptée par Camille Roux (2 décembre 2026)');
    await userEvent.click(screen.getByRole('button', { name: 'Versions précédentes' }));
    expect(api.getRightsVersions).toHaveBeenLastCalledWith('lames-de-brume', 2);
    expect(await within(list).findByText('Version 1')).toBeInTheDocument();
  });

  it('a load failure says so and retries', async () => {
    vi.mocked(api.getRights).mockRejectedValueOnce({ message: 'Projet introuvable' });
    render(<DroitsLicence slug="lames-de-brume" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Projet introuvable');
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByText('Copropriété à parts égales')).toBeInTheDocument();
  });
});
