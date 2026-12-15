'use client';

// AD-10: the console's « Journal d'activité » (admin + maintainer; the API re-checks the role from the DB).
// The section opens on a name search (no e-mail: a maintainer never sees one), then one person's log.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { ActionLogPeopleResponse, ActionLogPerson } from '@encre-et-plume/shared';
import { getActionLogPeople, getUserActionLog } from '../../lib/api';
import { ROLE_LABELS } from '../../lib/role';
import ActionLogTable from '../actionlog/ActionLogTable';
import Parts from '../Parts';

export function ActionLogPicker() {
  return (
    <section aria-labelledby="admin-journal-title">
      <h2 id="admin-journal-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Journal d&apos;activité
      </h2>
      <PersonSearch id="journal-search" hrefOf={(p) => `/admin/journal/${p.id}`} />
    </section>
  );
}

/** The staff name search (no e-mail: a maintainer never sees one), each result a link. Shared with AD-11. */
export function PersonSearch({ id, hrefOf }: { id: string; hrefOf: (p: ActionLogPerson) => string }) {
  const [search, setSearch] = useState('');
  const [result, setResult] = useState<{ q: string; res: ActionLogPeopleResponse | 'error' } | null>(null);
  const q = search.trim();

  useEffect(() => {
    if (q.length < 2) return;
    let live = true;
    const t = setTimeout(() => {
      getActionLogPeople(q).then(
        (res) => live && setResult({ q, res }),
        () => live && setResult({ q, res: 'error' }),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);

  const current = result && result.q === q ? result.res : null;
  return (
    <>
      <label htmlFor={id} style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
        Rechercher une personne
      </label>
      <input id={id} type="search" className="ep-input" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" style={{ width: '100%', maxWidth: 420, minHeight: 44, marginBottom: 14 }} />
      {q.length < 2 ? (
        <p style={{ color: 'var(--muted)', margin: 0 }}>Saisissez au moins deux lettres du nom.</p>
      ) : current === 'error' ? (
        <p role="alert" style={{ color: 'var(--red-text)', fontWeight: 700, margin: 0 }}>
          Impossible de rechercher pour le moment.
        </p>
      ) : !current ? (
        <p role="status" aria-busy="true" style={{ color: 'var(--muted)', margin: 0 }}>
          Recherche en cours
        </p>
      ) : current.items.length === 0 ? (
        <p style={{ color: 'var(--muted)', margin: 0 }}>Aucune personne ne correspond.</p>
      ) : (
        <ul className="ep-card" style={{ listStyle: 'none', margin: 0, padding: 0, maxWidth: 560 }}>
          {current.items.map((p) => (
            <li key={p.id} style={{ borderBottom: '1px solid var(--line)' }}>
              <Link href={hrefOf(p)} style={{ display: 'flex', alignItems: 'center', minHeight: 44, padding: '8px 14px', color: 'inherit', textDecoration: 'none' }}>
                <Parts items={[p.displayName, ROLE_LABELS[p.role]]} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function PersonActionLog({ id }: { id: string }) {
  return (
    <section aria-labelledby="admin-journal-title">
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
        <h2 id="admin-journal-title" className="ep-page-title" style={{ fontSize: 28, margin: 0 }}>
          Journal d&apos;activité
        </h2>
        <Link href="/admin/journal" style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>
          Changer de personne
        </Link>
      </div>
      <ActionLogTable key={id} load={(q) => getUserActionLog(id, q)} caption={(d) => (d?.person ? `Journal d'activité de ${d.person.displayName}` : "Journal d'activité")} showCaption />
    </section>
  );
}
