'use client';

// Task 36: a ranked list as a compact table, the admin tables' dense look (admin-table.css). Columns sort on click or Enter
// (`aria-sort` on the header; a « Trier par » select where the head is hidden under 768px). Sorting reorders the rows on
// screen, never which rows: the server ranks them, « Afficher plus » adds ten (up to 50).
import { useState, type ReactNode } from 'react';
import { TRENDS_LIMIT_MAX } from '@encre-et-plume/shared';
import OnBrandSelect from '../form/OnBrandSelect';
import { CaretDownIcon } from '../icons';
import '../admin/table/admin-table.css';

export interface RankColumn<T> {
  key: string;
  label: string;
  /** Numbers sort largest first on the first click, text A to Z. */
  sort: (row: T) => number | string;
  render: (row: T) => ReactNode;
  align?: 'right';
}

type Sort = { key: string; dir: 'asc' | 'desc' };

export default function RankTable<T>({
  label,
  rows,
  columns,
  rowKey,
  initialSort,
  shown,
  onMore,
  empty,
}: {
  label: string;
  rows: T[];
  columns: RankColumn<T>[];
  rowKey: (row: T) => string;
  /** The server's own ranking, shown as the active sort. */
  initialSort: Sort;
  shown: number;
  onMore: () => void;
  empty: string;
}) {
  const [sort, setSort] = useState<Sort>(initialSort);
  if (!rows.length) return <p className="st-none">{empty}</p>;
  const col = columns.find((c) => c.key === sort.key) ?? columns[0]!;
  const sorted = rows.slice(0, shown).sort((a, b) => {
    const [x, y] = [col.sort(a), col.sort(b)];
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'fr');
    return sort.dir === 'asc' ? c : -c; // a stable sort: ties keep the server's order
  });
  const toggle = (c: RankColumn<T>) =>
    setSort((s) => (s.key === c.key ? { key: c.key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: typeof c.sort(rows[0]!) === 'number' ? 'desc' : 'asc' }));

  return (
    <>
      <div className="adm-mobile-only adm-bar">
        <OnBrandSelect
          style={{ minHeight: 44 }}
          aria-label={`Trier ${label}`}
          value={`${sort.key}:${sort.dir}`}
          onChange={(e) => {
            const [key, dir] = e.target.value.split(':');
            setSort({ key: key!, dir: dir as Sort['dir'] });
          }}
        >
          {columns.flatMap((c) => [
            <option key={`${c.key}d`} value={`${c.key}:desc`}>{`${c.label} (décroissant)`}</option>,
            <option key={`${c.key}a`} value={`${c.key}:asc`}>{`${c.label} (croissant)`}</option>,
          ])}
        </OnBrandSelect>
      </div>
      <div className="adm-scroll">
        <table className="adm-table" aria-label={label}>
          <thead className="adm-head">
            <tr>
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  className="adm-th"
                  style={c.align ? { textAlign: c.align } : undefined}
                  aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                >
                  <button type="button" className="adm-sort" onClick={() => toggle(c)}>
                    {c.label}
                    {sort.key === c.key && (
                      <span aria-hidden style={{ display: 'inline-flex', transform: sort.dir === 'asc' ? 'rotate(180deg)' : undefined }}>
                        <CaretDownIcon size={12} />
                      </span>
                    )}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={rowKey(r)}>
                {columns.map((c) => {
                  const v = c.render(r);
                  return (
                    <td key={c.key} className="adm-cell" data-label={c.label} title={typeof v === 'string' ? v : undefined} style={c.align ? { textAlign: c.align } : undefined}>
                      {v}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > shown && shown < TRENDS_LIMIT_MAX && (
        <div className="st-more">
          <button type="button" className="ep-btn-compact ep-btn-compact--secondary st-tap" onClick={onMore}>
            Afficher plus
          </button>
        </div>
      )}
    </>
  );
}
