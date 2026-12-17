// PE-1 / P22 « Modifier la vitrine »: three slots, « Remplacer » searches the catalogue, « Retirer » frees a slot,
// « Enregistrer » sends the complete set in order.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../lib/api', () => ({ getCatalog: vi.fn(), setMyVitrine: vi.fn() }));
import * as api from '../lib/api';
import VitrineModal from '../components/espace-editeur/VitrineModal';

const slot = (id: string, title: string) => ({ workId: id, slug: `s-${id}`, title, cover: null });
const card = (id: string, title: string) => ({ id, slug: `s-${id}`, title, genre: 'Seinen', chapterCount: 2, likeCount: 0, complete: false, format: 'Manga' as const, cover: null, is18plus: false });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getCatalog).mockResolvedValue({ items: [card('w9', 'Le Fil de sel'), card('w1', 'Quai nord')], total: 2, page: 1, pageSize: 12, totalPages: 1 });
  vi.mocked(api.setMyVitrine).mockImplementation(async (ids: string[]) => ({ slots: ids.map((id) => slot(id, id)) }));
});

describe('VitrineModal', () => {
  it('replaces a free slot from a catalogue search and saves the set in order', async () => {
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<VitrineModal initial={[slot('w1', 'Quai nord')]} onClose={vi.fn()} onSaved={onSaved} />);
    const dialog = screen.getByRole('dialog', { name: 'Modifier la vitrine' });
    expect(within(dialog).getAllByText('Emplacement libre')).toHaveLength(2);
    await user.click(within(dialog).getByRole('button', { name: 'Remplacer le 2ᵉ emplacement' }));
    await user.type(within(dialog).getByLabelText('Chercher une série'), 'fil');
    await waitFor(() => expect(vi.mocked(api.getCatalog).mock.calls.at(-1)![0].get('q')).toBe('fil'));
    // A series already in the vitrine reads « Ajouté » and cannot be placed twice.
    await user.click(await within(dialog).findByRole('button', { name: 'Ajouter Le Fil de sel' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(api.setMyVitrine).toHaveBeenCalledWith(['w1', 'w9']);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('each result is one readable row: thumbnail, bold title, genre and chapters, badges, and an « Ajouter » / « Ajouté » state', async () => {
    vi.mocked(api.getCatalog).mockResolvedValue({
      items: [{ ...card('w9', 'Le Fil de sel'), is18plus: true, complete: true, chapterCount: 12 }, card('w1', 'Quai nord')],
      total: 2, page: 1, pageSize: 12, totalPages: 1,
    });
    const user = userEvent.setup();
    render(<VitrineModal initial={[slot('w1', 'Quai nord')]} onClose={vi.fn()} onSaved={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Remplacer le 2ᵉ emplacement' }));
    await user.type(screen.getByLabelText('Chercher une série'), 'a');
    const list = await screen.findByRole('list', { name: 'Résultats de la recherche' });
    const [fil, quai] = within(list).getAllByRole('listitem');
    expect(within(fil).getByText('Le Fil de sel').tagName).toBe('B');
    expect(fil).toHaveTextContent('Seinen 12 chapitres');
    expect(within(fil).getByText('18+')).toBeInTheDocument();
    expect(within(fil).getByText('Complet')).toBeInTheDocument();
    expect(within(fil).getByRole('button', { name: 'Ajouter Le Fil de sel' })).toHaveTextContent('Ajouter');
    expect(fil).toHaveClass('ep-row-hover');
    // Already in the vitrine: a plain « Ajouté » state, no second « Ajouter ».
    expect(within(quai).queryByRole('button')).toBeNull();
    expect(quai).toHaveTextContent('Ajouté');
    expect(within(quai).queryByText('18+')).toBeNull();
    // The list scrolls inside the modal, never the page.
    expect(list).toHaveStyle({ overflowY: 'auto' });
  });

  it('one live region, mounted empty before the search, says searching, then « Aucun résultat »', async () => {
    let answer: (v: unknown) => void = () => {};
    vi.mocked(api.getCatalog).mockImplementation(() => new Promise((r) => (answer = r)) as never);
    const user = userEvent.setup();
    render(<VitrineModal initial={[]} onClose={vi.fn()} onSaved={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Remplacer le 1ᵉʳ emplacement' }));
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('');
    await user.type(screen.getByLabelText('Chercher une série'), 'zz');
    expect(status).toHaveTextContent('Recherche…');
    await waitFor(() => expect(api.getCatalog).toHaveBeenCalled());
    answer({ items: [], total: 0, page: 1, pageSize: 12, totalPages: 0 });
    await waitFor(() => expect(status).toHaveTextContent('Aucun résultat'));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toBe(status); // the same node: its text changes, it is never remounted
  });

  it('announces the results it shows, and a failed search says so instead of « Aucun résultat »', async () => {
    const user = userEvent.setup();
    render(<VitrineModal initial={[]} onClose={vi.fn()} onSaved={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Remplacer le 1ᵉʳ emplacement' }));
    const status = screen.getByRole('status');
    await user.type(screen.getByLabelText('Chercher une série'), 'fil');
    await waitFor(() => expect(status).toHaveTextContent('2 résultats'));
    vi.mocked(api.getCatalog).mockRejectedValue(new Error('500'));
    await user.type(screen.getByLabelText('Chercher une série'), 'x');
    await waitFor(() => expect(status).toHaveTextContent('Impossible de charger les résultats.'));
    expect(status).not.toHaveTextContent('Aucun résultat');
    expect(screen.queryByRole('list', { name: 'Résultats de la recherche' })).toBeNull();
  });

  it('is keyboard reachable: Tab from the search reaches « Ajouter », Enter places the series', async () => {
    const user = userEvent.setup();
    render(<VitrineModal initial={[]} onClose={vi.fn()} onSaved={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Remplacer le 1ᵉʳ emplacement' }));
    await user.type(screen.getByLabelText('Chercher une série'), 'fil');
    await screen.findByRole('button', { name: 'Ajouter Le Fil de sel' });
    await user.tab();
    expect(screen.getByRole('button', { name: 'Ajouter Le Fil de sel' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Le Fil de sel')).toBeInTheDocument();
    expect(screen.queryByLabelText('Chercher une série')).toBeNull();
  });

  it('« Retirer » frees a slot; the remaining ones keep their order', async () => {
    const user = userEvent.setup();
    render(<VitrineModal initial={[slot('w1', 'Quai nord'), slot('w2', 'Le Fil de sel'), slot('w3', 'Marée noire')]} onClose={vi.fn()} onSaved={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Retirer Le Fil de sel de la vitrine' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(api.setMyVitrine).toHaveBeenCalledWith(['w1', 'w3']);
  });

  it('a refused save stays open with the reason', async () => {
    vi.mocked(api.setMyVitrine).mockRejectedValue({ statusCode: 404, message: 'Cette série est introuvable.' });
    const user = userEvent.setup();
    render(<VitrineModal initial={[slot('w1', 'Quai nord')]} onClose={vi.fn()} onSaved={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cette série est introuvable.');
  });
});
