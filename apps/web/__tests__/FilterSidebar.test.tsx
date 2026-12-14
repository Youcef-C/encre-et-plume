import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EMPTY_FILTERS } from '../lib/catalog';
import FilterSidebar from '../components/catalog/FilterSidebar';

describe('FilterSidebar (DR-2 FE-4 — redesign checklists, auto-apply, no "Appliquer")', () => {
  it('renders the "Filtrer" title and a "Tout effacer" affordance calling onReset (F1)', async () => {
    const user = userEvent.setup();
    const onReset = vi.fn();
    render(<FilterSidebar filters={EMPTY_FILTERS} onChange={vi.fn()} onReset={onReset} />);
    expect(screen.getByText('Filtrer')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Tout effacer' }));
    expect(onReset).toHaveBeenCalled();
  });

  it('never renders an "Appliquer les filtres" button', () => {
    render(<FilterSidebar filters={EMPTY_FILTERS} onChange={vi.fn()} onReset={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /appliquer/i })).not.toBeInTheDocument();
  });

  it('never renders a THÈMES section', () => {
    render(<FilterSidebar filters={EMPTY_FILTERS} onChange={vi.fn()} onReset={vi.fn()} />);
    expect(screen.queryByText(/th[eè]mes/i)).not.toBeInTheDocument();
  });

  it('no longer carries the sort — it lives in the catalogue header « Trier » menu', () => {
    render(<FilterSidebar filters={EMPTY_FILTERS} onChange={vi.fn()} onReset={vi.fn()} />);
    expect(screen.queryByRole('combobox', { name: 'Trier' })).not.toBeInTheDocument();
  });

  it('renders the redesign groups in order: Genre, Statut, Public, then the extra facets, Étiquettes last', () => {
    render(<FilterSidebar filters={EMPTY_FILTERS} onChange={vi.fn()} onReset={vi.fn()} />);
    const groups = screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'));
    expect(groups).toEqual(['Genre', 'Statut', 'Public', 'Format', 'Longueur', 'Langue', 'Étiquettes']);
  });

  describe('debounced search', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('auto-applies the search text after a debounce, no submit button', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const onChange = vi.fn();
      render(<FilterSidebar filters={EMPTY_FILTERS} onChange={onChange} onReset={vi.fn()} />);
      const input = screen.getByLabelText('Titre, auteur…');
      await user.type(input, 'Ronin');
      expect(onChange).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(400);
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ q: 'Ronin' }));
    });

    it('resyncs the local search text when filters.q changes externally', () => {
      const { rerender } = render(<FilterSidebar filters={EMPTY_FILTERS} onChange={vi.fn()} onReset={vi.fn()} />);
      rerender(<FilterSidebar filters={{ ...EMPTY_FILTERS, q: 'Ronin' }} onChange={vi.fn()} onReset={vi.fn()} />);
      expect(screen.getByLabelText('Titre, auteur…')).toHaveValue('Ronin');
    });
  });

  describe('GENRE checklist + ÉTIQUETTES picker (full F-20 vocabulary)', () => {
    it('lists Seinen / Shōnen / Josei / Tranche de vie, ticked when selected', () => {
      render(<FilterSidebar filters={{ ...EMPTY_FILTERS, genre: ['shonen'] }} onChange={vi.fn()} onReset={vi.fn()} />);
      const genre = within(screen.getByRole('group', { name: 'Genre' }));
      expect(genre.getAllByRole('checkbox').map((c) => c.closest('label')?.textContent)).toEqual([
        'Seinen',
        'Shōnen',
        'Josei',
        'Tranche de vie',
      ]);
      expect(genre.getByRole('checkbox', { name: 'Shōnen' })).toBeChecked();
      expect(genre.getByRole('checkbox', { name: 'Seinen' })).not.toBeChecked();
    });

    it('ticking a listed genre adds its id; unticking removes it', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const { rerender } = render(<FilterSidebar filters={EMPTY_FILTERS} onChange={onChange} onReset={vi.fn()} />);
      await user.click(screen.getByRole('checkbox', { name: 'Tranche de vie' }));
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ genre: ['slice-of-life'] }));

      rerender(<FilterSidebar filters={{ ...EMPTY_FILTERS, genre: ['seinen', 'josei'] }} onChange={onChange} onReset={vi.fn()} />);
      await user.click(screen.getByRole('checkbox', { name: 'Seinen' }));
      expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ genre: ['josei'] }));
    });

    it('adding a genre via the ÉTIQUETTES picker resolves the fr label to an id and calls onChange', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(<FilterSidebar filters={EMPTY_FILTERS} onChange={onChange} onReset={vi.fn()} />);
      const input = screen.getByRole('combobox', { name: 'Ajouter un genre' });
      await user.type(input, 'Action');
      await user.keyboard('{Enter}');
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ genre: ['action'] }));
    });

    it('a selected genre outside the checklist shows as a removable GenreChip under ÉTIQUETTES', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(<FilterSidebar filters={{ ...EMPTY_FILTERS, genre: ['seinen', 'action'] }} onChange={onChange} onReset={vi.fn()} />);
      // The listed genre stays a ticked checkbox, never a chip.
      expect(screen.queryByRole('button', { name: 'Retirer Seinen' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Retirer Action' }));
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ genre: ['seinen'] }));
    });
  });

  describe('STATUT (single-select, exclusive checkboxes)', () => {
    it('reads « En cours » / « Terminé »; ticking one sets statut', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(<FilterSidebar filters={EMPTY_FILTERS} onChange={onChange} onReset={vi.fn()} />);
      const statut = within(screen.getByRole('group', { name: 'Statut' }));
      expect(statut.getAllByRole('checkbox')).toHaveLength(2);
      await user.click(statut.getByRole('checkbox', { name: 'Terminé' }));
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ statut: 'complete' }));
    });

    it('ticking the other one replaces it; unticking the checked one clears it', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(<FilterSidebar filters={{ ...EMPTY_FILTERS, statut: 'complete' }} onChange={onChange} onReset={vi.fn()} />);
      expect(screen.getByRole('checkbox', { name: 'Terminé' })).toBeChecked();
      await user.click(screen.getByRole('checkbox', { name: 'En cours' }));
      expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ statut: 'en-cours' }));
      await user.click(screen.getByRole('checkbox', { name: 'Terminé' }));
      expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ statut: undefined }));
    });
  });

  it('renders FORMAT checkboxes, immediate multi-select on change', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<FilterSidebar filters={EMPTY_FILTERS} onChange={onChange} onReset={vi.fn()} />);
    await user.click(screen.getByRole('checkbox', { name: 'Manga' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ format: ['Manga'] }));
  });

  describe('PUBLIC multi-select (round 2b)', () => {
    it('renders "Tout public" / "Mature" / "18+"', () => {
      render(<FilterSidebar filters={EMPTY_FILTERS} onChange={vi.fn()} onReset={vi.fn()} />);
      expect(screen.getByRole('checkbox', { name: 'Tout public' })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Mature' })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: '18+' })).toBeInTheDocument();
    });

    it('"Tout public" is ticked when public is empty', () => {
      render(<FilterSidebar filters={EMPTY_FILTERS} onChange={vi.fn()} onReset={vi.fn()} />);
      expect(screen.getByRole('checkbox', { name: 'Tout public' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Mature' })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: '18+' })).not.toBeChecked();
    });

    it('ticking "Mature" selects it and calls onChange', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(<FilterSidebar filters={EMPTY_FILTERS} onChange={onChange} onReset={vi.fn()} />);
      await user.click(screen.getByRole('checkbox', { name: 'Mature' }));
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ public: ['mature'] }));
    });

    it('"Mature" and "18+" toggle independently — both can be selected at once', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(<FilterSidebar filters={{ ...EMPTY_FILTERS, public: ['mature'] }} onChange={onChange} onReset={vi.fn()} />);
      expect(screen.getByRole('checkbox', { name: 'Mature' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Tout public' })).not.toBeChecked();
      await user.click(screen.getByRole('checkbox', { name: '18+' }));
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ public: ['mature', '18plus'] }));
    });

    it('ticking "Tout public" clears both Mature and 18+', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(<FilterSidebar filters={{ ...EMPTY_FILTERS, public: ['mature', '18plus'] }} onChange={onChange} onReset={vi.fn()} />);
      await user.click(screen.getByRole('checkbox', { name: 'Tout public' }));
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ public: [] }));
    });
  });

  it('renders LONGUEUR checkboxes (single-select), immediate on change', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<FilterSidebar filters={EMPTY_FILTERS} onChange={onChange} onReset={vi.fn()} />);
    await user.click(screen.getByRole('checkbox', { name: /court/i }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ longueur: 'court' }));
  });

  it('renders exactly 3 LANGUE checkboxes, no "Traduit"', () => {
    render(<FilterSidebar filters={EMPTY_FILTERS} onChange={vi.fn()} onReset={vi.fn()} />);
    expect(screen.getByRole('checkbox', { name: 'Français' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'English' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '日本語' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Traduit' })).not.toBeInTheDocument();
  });

  it('never renders a bare native radio or chip toggle (redesign checklist style only)', () => {
    render(<FilterSidebar filters={EMPTY_FILTERS} onChange={vi.fn()} onReset={vi.fn()} />);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(document.querySelectorAll('[aria-pressed]')).toHaveLength(0);
  });
});
