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
    // A series already in the vitrine is not offered twice.
    expect(within(dialog).queryByRole('button', { name: 'Placer Quai nord' })).toBeNull();
    await user.click(await within(dialog).findByRole('button', { name: 'Placer Le Fil de sel' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(api.setMyVitrine).toHaveBeenCalledWith(['w1', 'w9']);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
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
