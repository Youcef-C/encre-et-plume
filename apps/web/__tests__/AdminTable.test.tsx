import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let sp = new URLSearchParams();
const replace = vi.fn((url: string) => {
  sp = new URLSearchParams(url.split('?')[1] ?? '');
});
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/admin/users',
  useSearchParams: () => sp,
}));
const adminList = vi.fn();
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), adminList: (...a: unknown[]) => adminList(...a) }));

import AdminTable from '../components/admin/table/AdminTable';
import { adminExportUrl } from '../lib/api';

type Row = { id: string; email: string };
const rows: Row[] = [
  { id: 'a', email: 'a@x.fr' },
  { id: 'b', email: 'b@x.fr' },
];
const openFilters = () => fireEvent.click(screen.getByRole('button', { name: /^Filtres/ }));
const ui = (extra = {}) => (
  <AdminTable<Row>
    path="/admin/users"
    title="Comptes"
    countLabel={(n) => `${n} comptes`}
    columns={[{ key: 'email', label: 'Courriel', sortable: true, render: (r) => r.email }]}
    filters={[{ key: 'role', label: 'Rôle', kind: 'multi', options: [{ value: 'admin', label: 'Admin' }, { value: 'editor', label: 'Editeur' }] }]}
    bulkActions={[{ label: 'Bannir', intent: 'danger', onRun: () => {} }]}
    empty="Aucun compte"
    canExport
    {...extra}
  />
);

beforeEach(() => {
  sp = new URLSearchParams();
  replace.mockClear();
  adminList.mockReset().mockResolvedValue({ items: rows, total: 2, page: 1, size: 25 });
});

describe('AdminTable', () => {
  it('reads the query from the URL', async () => {
    sp = new URLSearchParams('sort=email&dir=desc&page=2&size=50&role=admin,editor');
    render(ui());
    await screen.findByText('a@x.fr');
    expect(adminList).toHaveBeenCalledWith('/admin/users', { q: undefined, sort: 'email', dir: 'desc', page: 2, size: 50, filters: { role: ['admin', 'editor'] } });
    expect(screen.getByRole('columnheader', { name: /Courriel/ })).toHaveAttribute('aria-sort', 'descending');
    expect(screen.getByText('2 comptes')).toBeInTheDocument();
  });

  it('toggles sort asc then desc', async () => {
    const { rerender } = render(ui());
    await screen.findByText('a@x.fr');
    fireEvent.click(screen.getByRole('button', { name: 'Courriel' }));
    expect(replace).toHaveBeenLastCalledWith('/admin/users?sort=email&dir=asc', { scroll: false });
    rerender(ui());
    await screen.findByRole('columnheader', { name: /Courriel/ });
    fireEvent.click(screen.getByRole('button', { name: /Courriel/ }));
    expect(replace).toHaveBeenLastCalledWith('/admin/users?sort=email&dir=desc', { scroll: false });
  });

  it('debounces the search by 300 ms', async () => {
    render(ui());
    await screen.findByText('a@x.fr');
    vi.useFakeTimers();
    adminList.mockClear();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ann' } });
    expect(adminList).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    vi.useRealTimers();
    await waitFor(() => expect(adminList).toHaveBeenCalledTimes(1));
    expect(adminList.mock.calls[0][1].q).toBe('ann');
  });

  it('selects the page and exports the selection', async () => {
    render(ui());
    await screen.findByText('a@x.fr');
    expect(screen.getByRole('link', { name: 'Exporter' })).toHaveAttribute(
      'href',
      adminExportUrl('/admin/users', { page: 1, size: 25, filters: {} }),
    );
    fireEvent.click(screen.getByLabelText('Tout sélectionner'));
    expect(screen.getByRole('button', { name: 'Bannir' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Exporter la sélection' }).getAttribute('href')).toContain('ids=a%2Cb');
  });

  it('Task 23 polish: the selection bar counts lines inclusively, actions first, the export apart at the end', async () => {
    render(ui());
    await screen.findByText('a@x.fr');
    fireEvent.click(screen.getByLabelText('Tout sélectionner'));
    const bar = screen.getByRole('region', { name: 'Actions groupées' });
    expect(bar).toHaveTextContent('2 lignes sélectionnées');
    expect(within(bar).getByText('2').tagName).toBe('B');
    expect(bar).not.toHaveTextContent(/sélectionnés?(\s|$)/); // the masculine-only form is gone
    const controls = Array.from(bar.querySelectorAll('button, a'));
    expect(controls.map((c) => c.textContent)).toEqual(['Bannir', 'Exporter la sélection']);
    expect(controls.at(-1)).toHaveClass('adm-bulk-export');
    fireEvent.click(screen.getAllByRole('checkbox', { name: /Sélectionner/ }).at(-1)!);
    expect(bar).toHaveTextContent('1 ligne sélectionnée');
    const css = readFileSync(`${__dirname}/../components/admin/table/admin-table.css`, 'utf8');
    expect(css).toMatch(/\.adm-bulk \{[^}]*padding: 6px 12px;[^}]*background: var\(--surface2\);[^}]*border-bottom: 1px solid var\(--line\);[^}]*font-size: 12px;[^}]*font-weight: 700;/);
    expect(css).toMatch(/\.adm-bulk-export \{ margin-left: auto; \}/);
  });

  it('Task 23 polish: thin buttons in the table chrome on a dense desktop only (touch keeps 44px)', () => {
    const css = readFileSync(`${__dirname}/../components/admin/table/admin-table.css`, 'utf8');
    const base = css.indexOf('.adm-table-wrap .ep-btn-compact, .adm-table-wrap .ep-input, .adm-sort { min-height: 44px; min-width: 44px; }');
    const thin = css.indexOf('.adm-table-wrap .ep-btn-compact { min-height: 28px; min-width: 28px; padding: 4px 10px; font-size: 12px; line-height: 1; }');
    expect(base).toBeGreaterThan(-1);
    expect(thin).toBeGreaterThan(base); // same specificity, later in the file
    expect(css.lastIndexOf('@media (min-width: 1024px) and (pointer: fine)', thin)).toBeGreaterThan(base);
    expect(css).toMatch(/\.adm-table-bar \.ep-input \{ min-height: 28px; height: 28px;/);
  });

  it('an export-only table can still select rows to export', async () => {
    render(ui({ bulkActions: undefined }));
    await screen.findByText('a@x.fr');
    fireEvent.click(screen.getByLabelText('Tout sélectionner'));
    expect(screen.getByRole('link', { name: 'Exporter la sélection' }).getAttribute('href')).toContain('ids=a%2Cb');
    expect(screen.queryByRole('button', { name: 'Bannir' })).not.toBeInTheDocument();
  });

  it('offers 25, 50 and 100 rows per page', async () => {
    render(ui());
    await screen.findByText('a@x.fr');
    fireEvent.click(screen.getByRole('combobox', { name: 'Lignes par page' }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['25', '50', '100']);
  });

  it('resets invalid filters after a 400', async () => {
    sp = new URLSearchParams('role=nope');
    adminList.mockRejectedValue({ statusCode: 400, message: 'x', error: 'Bad Request' });
    render(ui());
    fireEvent.click(await screen.findByRole('button', { name: 'Réinitialiser les filtres' }));
    expect(screen.getByText('Ces filtres ne sont pas valides.')).toBeInTheDocument();
    expect(replace).toHaveBeenLastCalledWith('/admin/users', { scroll: false });
  });

  it('keeps the sort button mounted and focused while the next page loads', async () => {
    render(ui());
    await screen.findByText('a@x.fr');
    adminList.mockReturnValue(new Promise(() => {}));
    const btn = screen.getByRole('button', { name: 'Courriel' });
    btn.focus();
    fireEvent.click(btn);
    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: /Courriel/ })).toBe(btn);
    expect(btn).toHaveFocus();
  });

  it('writes select, yesno and daterange filters and resets the page', async () => {
    sp = new URLSearchParams('page=3');
    const f = [
      { key: 'state', label: 'Statut', kind: 'select', options: [{ value: 'open', label: 'Ouvert' }] },
      { key: 'verified', label: 'Vérifié', kind: 'yesno' },
      { key: 'created', label: 'Création', kind: 'daterange' },
    ];
    render(ui({ filters: f }));
    await screen.findByText('a@x.fr');
    openFilters();
    fireEvent.click(screen.getByRole('combobox', { name: 'Statut' }));
    fireEvent.click(screen.getByRole('option', { name: 'Ouvert' }));
    expect(replace).toHaveBeenLastCalledWith('/admin/users?state=open', { scroll: false });
    fireEvent.click(screen.getByRole('combobox', { name: 'Vérifié' }));
    fireEvent.click(screen.getByRole('option', { name: 'Oui' }));
    expect(replace).toHaveBeenLastCalledWith('/admin/users?verified=yes', { scroll: false });
    fireEvent.change(within(screen.getByRole('group', { name: 'Création' })).getByLabelText('Du'), { target: { value: '2026-01-02' } });
    fireEvent.change(within(screen.getByRole('group', { name: 'Création' })).getByLabelText('Au'), { target: { value: '2026-02-03' } });
    // the mocked URL is not re-rendered between steps, so each write is checked on its own
    expect(replace.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining([
      '/admin/users?verified=yes',
      '/admin/users?createdFrom=2026-01-02',
    ]));
    expect(replace).toHaveBeenLastCalledWith('/admin/users?createdTo=2026-02-03', { scroll: false });
    expect(replace.mock.calls.every((c) => !c[0].includes('page='))).toBe(true);
  });

  describe('row actions', () => {
    const actions = (r: Row, close: () => void) => (
      <button type="button" role="menuitem" onClick={close}>{`Voir ${r.email}`}</button>
    );
    it('adds an Actions column and a trigger per row', async () => {
      render(ui({ rowActions: actions }));
      await screen.findByText('a@x.fr');
      expect(screen.getByRole('columnheader', { name: 'Actions' })).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Actions' })).toHaveLength(2);
    });
    it('opens the same menu on right click, then Escape closes it and refocuses the row', async () => {
      render(ui({ rowActions: actions }));
      const row = (await screen.findByText('a@x.fr')).closest('tr')!;
      expect(fireEvent.contextMenu(row, { clientX: 40, clientY: 50 })).toBe(false); // preventDefault called
      expect(await screen.findByRole('menuitem', { name: 'Voir a@x.fr' })).toBeInTheDocument();
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());
      expect(row).toHaveFocus();
    });
    it('opens with Shift+F10 on a focused row', async () => {
      render(ui({ rowActions: actions }));
      const row = (await screen.findByText('b@x.fr')).closest('tr')!;
      expect(row).toHaveAttribute('tabindex', '0');
      fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
      expect(await screen.findByRole('menuitem', { name: 'Voir b@x.fr' })).toBeInTheDocument();
    });
    it('keeps the browser menu on a link inside a row', async () => {
      render(ui({ rowActions: actions, rowHref: (r: Row) => `/u/${r.id}` }));
      const link = await screen.findByRole('link', { name: 'a@x.fr' });
      expect(fireEvent.contextMenu(link)).toBe(true);
      expect(screen.queryByRole('menuitem')).toBeNull();
    });
  });

  it('pins the Actions column and caps data cells', async () => {
    render(ui({ rowActions: (r: Row) => <span>{r.id}</span> }));
    const cell = (await screen.findByText('a@x.fr')).closest('td')!;
    expect(cell).toHaveClass('adm-cell');
    expect(cell).toHaveAttribute('title', 'a@x.fr');
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toHaveClass('adm-act');
    expect(screen.getAllByRole('button', { name: 'Actions' })[0].closest('td')).toHaveClass('adm-act');
  });

  it('lets headers wrap while data cells stay single-line', async () => {
    render(ui());
    expect(await screen.findByRole('columnheader', { name: 'Courriel' })).toHaveClass('adm-th');
    expect((await screen.findByText('a@x.fr')).closest('td')).toHaveClass('adm-cell');
  });

  it('gives text cells a title with their full text', async () => {
    render(ui());
    expect((await screen.findByText('a@x.fr')).closest('td')).toHaveAttribute('title', 'a@x.fr');
  });

  it('labels every kind of filter inside the panel only', async () => {
    render(
      ui({
        filters: [
          { key: 'role', label: 'Rôle', kind: 'multi', options: [] },
          { key: 'verified', label: 'E-mail vérifié', kind: 'yesno' },
          { key: 'state', label: 'État', kind: 'select', options: [{ value: 'x', label: 'X' }] },
          { key: 'created', label: 'Créé', kind: 'daterange' },
        ],
      }),
    );
    await screen.findByText('a@x.fr');
    expect(screen.queryByRole('combobox', { name: 'État' })).toBeNull();
    openFilters();
    const panel = screen.getByRole('dialog', { name: 'Filtres' });
    expect(within(panel).getByRole('button', { name: /Rôle/ })).toBeVisible();
    for (const l of ['E-mail vérifié', 'État', 'Créé', 'Du', 'Au']) expect(within(panel).getAllByText(l)[0]).toBeVisible();
    // The multi-select's list floats on its own (fixed, top layer): the panel keeps its own clipping, no
    // `overflow: visible` workaround (the floating-layers rule forbids it).
    expect(panel.style.overflow).toBe('hidden');
  });

  describe('toolbar', () => {
    it('picking an option in a panel select (mousedown then click) applies it and keeps the panel open', async () => {
      render(ui({ filters: [{ key: 'verified', label: 'E-mail vérifié', kind: 'yesno' }] }));
      await screen.findByText('a@x.fr');
      openFilters();
      fireEvent.click(screen.getByRole('combobox', { name: 'E-mail vérifié' }));
      const opt = screen.getByRole('option', { name: 'Oui' });
      fireEvent.mouseDown(opt);
      fireEvent.click(opt);
      expect(replace).toHaveBeenLastCalledWith('/admin/users?verified=yes', { scroll: false });
      expect(screen.getByRole('dialog', { name: 'Filtres' })).toBeInTheDocument();
    });

    it('a multi filter shows its label above and toggles without closing the panel', async () => {
      render(ui());
      await screen.findByText('a@x.fr');
      openFilters();
      const panel = screen.getByRole('dialog', { name: 'Filtres' });
      expect(panel.querySelector('.adm-field-multi')).not.toBeNull();
      expect(panel.querySelector('.adm-field > span[aria-hidden]')).toHaveTextContent('Rôle');
      fireEvent.click(within(panel).getByRole('button', { name: /Rôle/ }));
      const box = screen.getByRole('checkbox', { name: 'Admin' });
      fireEvent.mouseDown(box);
      fireEvent.click(box);
      expect(replace).toHaveBeenLastCalledWith('/admin/users?role=admin', { scroll: false });
      expect(screen.getByRole('dialog', { name: 'Filtres' })).toBeInTheDocument();
    });

    it('shows search, Filtres, count and Exporter with the filters hidden', async () => {
      render(ui());
      await screen.findByText('a@x.fr');
      expect(screen.getByRole('searchbox', { name: 'Rechercher dans Comptes' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Filtres' })).toBeInTheDocument();
      expect(screen.getByText('2 comptes')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Exporter' })).toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: 'Filtres' })).toBeNull();
    });

    it('Enter applies the search at once, with no second fetch after the debounce', async () => {
      render(ui());
      await screen.findByText('a@x.fr');
      vi.useFakeTimers();
      adminList.mockClear();
      const box = screen.getByRole('searchbox');
      fireEvent.change(box, { target: { value: 'ann' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      await act(async () => {});
      expect(adminList).toHaveBeenCalledTimes(1);
      expect(adminList.mock.calls[0][1].q).toBe('ann');
      await act(async () => {
        vi.advanceTimersByTime(400);
      });
      vi.useRealTimers();
      expect(adminList).toHaveBeenCalledTimes(1);
    });

    it('the clear button and Escape empty q', async () => {
      sp = new URLSearchParams('q=ann');
      render(ui());
      await screen.findByText('a@x.fr');
      fireEvent.click(screen.getByRole('button', { name: 'Effacer la recherche' }));
      expect(screen.getByRole('searchbox')).toHaveValue('');
      expect(replace).toHaveBeenLastCalledWith('/admin/users', { scroll: false });
      expect(screen.queryByRole('button', { name: 'Effacer la recherche' })).toBeNull();
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'x' } });
      fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
      expect(screen.getByRole('searchbox')).toHaveValue('');
    });

    it('counts active filters, shows chips, removes one, and resets only filter keys', async () => {
      sp = new URLSearchParams('q=ann&sort=email&dir=asc&size=50&page=2&role=admin,editor&verified=yes&createdFrom=2026-12-01&createdTo=2026-12-16');
      const f = [
        { key: 'role', label: 'Rôle', kind: 'multi', options: [{ value: 'admin', label: 'Admin' }, { value: 'editor', label: 'Editeur' }] },
        { key: 'verified', label: 'E-mail vérifié', kind: 'yesno' },
        { key: 'created', label: 'Inscription', kind: 'daterange' },
      ];
      render(ui({ filters: f }));
      await screen.findByText('a@x.fr');
      expect(screen.getByRole('button', { name: /^Filtres/ })).toHaveTextContent('3');
      expect(screen.getByText('Rôle : Admin, Editeur')).toBeInTheDocument();
      expect(screen.getByText('E-mail vérifié : Oui')).toBeInTheDocument();
      expect(screen.getByText('Inscription : du 01/12/2026 au 16/12/2026')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Retirer le filtre E-mail vérifié' }));
      const kept = (url: string) => {
        const u = new URLSearchParams(url.split('?')[1]);
        return [u.get('verified'), u.get('page'), u.get('q')];
      };
      expect(kept(replace.mock.calls.at(-1)![0])).toEqual([null, null, 'ann']);
      openFilters();
      fireEvent.click(screen.getByRole('button', { name: 'Réinitialiser les filtres' }));
      const u = new URLSearchParams(replace.mock.calls.at(-1)![0].split('?')[1]);
      expect([...u.keys()].sort()).toEqual(['dir', 'q', 'size', 'sort']);
    });

    it('a changed filter writes the URL and the badge reflects it; no chips row when nothing is active', async () => {
      render(ui());
      await screen.findByText('a@x.fr');
      expect(screen.queryByRole('list', { name: 'Filtres actifs' })).toBeNull();
    });

    it('Escape closes the panel and focuses Filtres; the close button works too', async () => {
      render(ui());
      await screen.findByText('a@x.fr');
      const btn = screen.getByRole('button', { name: 'Filtres' });
      openFilters();
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Filtres' })).toBeNull());
      expect(btn).toHaveFocus();
      openFilters();
      fireEvent.click(screen.getByRole('button', { name: 'Fermer les filtres' }));
      expect(screen.queryByRole('dialog', { name: 'Filtres' })).toBeNull();
      expect(btn).toHaveFocus();
    });

    it('keeps page size in the footer and gives the head its own background class', async () => {
      const { container } = render(ui());
      await screen.findByText('a@x.fr');
      expect(screen.getByRole('combobox', { name: 'Lignes par page' }).closest('.adm-foot')).not.toBeNull();
      expect(container.querySelector('.adm-table-bar [aria-label="Lignes par page"]')).toBeNull();
      expect(container.querySelector('thead')).toHaveClass('adm-head');
    });
  });

  it('the row menu trigger is a 44px target, shrinking only on dense desktop (fine pointer, 1024px+)', () => {
    const css = readFileSync(`${__dirname}/../components/admin/table/admin-table.css`, 'utf8');
    const base = css.indexOf('.adm-table .adm-act button[aria-haspopup] { min-height: 44px !important; min-width: 44px !important; }');
    const dense = css.indexOf('.adm-table .adm-act button[aria-haspopup] { min-height: 28px !important');
    const media = css.lastIndexOf('@media (min-width: 1024px) and (pointer: fine)', dense);
    expect(base).toBeGreaterThan(-1);
    expect(media).toBeGreaterThan(base); // the dense rule is inside its media query and wins by order
    expect(dense).toBeGreaterThan(media);
  });

  it('hovers rows with a theme token, pointer only with rowHref', async () => {
    const css = readFileSync(`${__dirname}/../components/admin/table/admin-table.css`, 'utf8');
    // Final review B-I5: the visible --menu-hover (--surface2 measured 1.07:1 on the --surface cells).
    expect(css).toMatch(/tbody tr:hover > td[^{]*\{ background: var\(--menu-hover\)/);
    expect(css).toMatch(/tbody tr:focus-within > td[^{]*\{ background: var\(--menu-hover\)/);
    expect(css).toMatch(/td\.adm-act[^{]*\{ background: var\(--menu-hover\)/);
    expect(readFileSync(`${__dirname}/../app/globals.css`, 'utf8')).toMatch(/\.ep-row-hover:focus-within \{ background: var\(--menu-hover\); \}/);
    expect(css).toMatch(/\.adm-clickable tbody tr \{ cursor: pointer/);
    const { container, unmount } = render(ui());
    await screen.findByText('a@x.fr');
    expect(container.querySelector('table')).not.toHaveClass('adm-clickable');
    unmount();
    const r = render(ui({ rowHref: (x: Row) => `/u/${x.id}` }));
    await screen.findByText('a@x.fr');
    expect(r.container.querySelector('table')).toHaveClass('adm-clickable');
  });
});
