'use client';

// Studio · Tout le tome — redesign 1E « Table de montage »: every planche of every chapter as one
// production sheet (stage bar, holder, échéance, linked files), one grey group row per chapter, and on
// the right the tome's progress, what is blocked and the density grid. Replaces the CS-6 arrangement
// grid: reordering lives in the chemin de fer (1B); the CS-6 « Couverture » toggle (does a chapter open
// on a cover) lives in each chapter row's ⋯ menu.
import { daysUntil, localDate } from './relayStatus';
import { useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { chapterPageNumbers, PAGE_STAGES, type PageStage, type WorkspaceChapter, type WorkspacePage } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { createPage, deleteChapter, updateChapter } from '../../lib/api';
import { FileTextIcon } from '../icons';
import Parts from '../Parts';
import Toast from '../Toast';
import ConfirmDialog from '../projet/ConfirmDialog';
import ContextMenu, { MenuHead, MenuNote, MenuRow, type MenuPoint } from './ContextMenu';
import { drawingVersion, STAGE_META } from './PlanchesTab';
import { Splitter, usePanelSize } from './Resizable';
import { useStudioProject } from './StudioProject';
import './tome.css';

type Filter = 'tout' | 'moi' | 'retard' | 'corrections';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'tout', label: 'Tout' },
  { key: 'moi', label: 'À moi' },
  { key: 'retard', label: 'En retard' },
  { key: 'corrections', label: 'Corrections' },
];
/** « Avancement du tome » rows (the frame's four). */
const PROGRESS: PageStage[] = ['scenario', 'nemu', 'encrage', 'valide'];
/** An échéance this close (in days) is drawn red before it is late. */
const DUE_SOON = 2;

const rank = (s: PageStage) => PAGE_STAGES.indexOf(s);
const pad = (n: number) => String(n).padStart(2, '0');
const num = (from: number, to: number) => (from === to ? pad(from) : `${pad(from)}–${pad(to)}`);
const firstName = (name: string) => name.split(' ')[0] ?? name;
const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;
const chapterLabel = (c: WorkspaceChapter) => (c.title ? `Ch. ${c.number}, ${c.title}` : `Ch. ${c.number}`); // aria only


interface Row {
  page: WorkspacePage;
  from: number;
  to: number;
  /** Planche numbers it takes (a double takes two). */
  width: number;
  late: number | null; // days late, null when not late
  soon: boolean;
  corrections: boolean;
}

export default function ToutLeTome() {
  const aside = usePanelSize('tome-side', 242, 200, 440); // the right column, resizable from 1100px
  const { account } = useSession();
  const { slug, workspace, reload, setWorkspace, chapter } = useStudioProject();
  const canWrite = workspace.viewer.canWrite;
  const me = account?.id ?? null;
  const ids = useId();

  const [filter, setFilter] = useState<Filter>('tout');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<{ chapter: WorkspaceChapter; at: MenuPoint } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<WorkspaceChapter | null>(null);

  const groups = useMemo(
    () =>
      [...workspace.chapters]
        .sort((a, b) => a.number - b.number)
        .map((c) => {
          const pages = workspace.pages.filter((p) => p.chapterId === c.id).sort((a, b) => a.position - b.position);
          const nums = chapterPageNumbers(pages);
          const rows: Row[] = pages.map((page, i) => {
            const { from, to } = nums[i]!;
            const days = page.dueDate && page.stage !== 'valide' ? daysUntil(page.dueDate) : null;
            return {
              page,
              from,
              to,
              width: to - from + 1,
              late: days !== null && days < 0 ? -days : null,
              soon: days !== null && days >= 0 && days <= DUE_SOON,
              corrections: page.stage === 'corrections' || page.openCorrectionCount > 0,
            };
          });
          const numbered = nums.at(-1)?.to ?? 0;
          const validated = rows.filter((r) => r.page.stage === 'valide').reduce((n, r) => n + r.width, 0);
          return {
            chapter: c,
            rows,
            numbered,
            validated,
            planned: Math.max(c.targetPages ?? 0, numbered),
            done: rows.length > 0 && validated === numbered,
          };
        }),
    [workspace.chapters, workspace.pages],
  );

  const allRows = groups.flatMap((g) => g.rows.map((r) => ({ g, r })));
  const planned = groups.reduce((n, g) => n + g.planned, 0);
  const reached = (s: PageStage) => allRows.filter(({ r }) => rank(r.page.stage) >= rank(s)).reduce((n, { r }) => n + r.width, 0);

  const matches = (r: Row) =>
    filter === 'tout' ||
    (filter === 'moi'
      ? r.page.assignees[0]?.accountId === me && r.page.stage !== 'valide'
      : filter === 'retard'
        ? r.late !== null
        : r.corrections);

  const blocked = allRows
    .filter(({ r }) => r.page.stage !== 'valide')
    .map(({ g, r }) => {
      const why = [
        r.page.openCorrectionCount > 0 ? plural(r.page.openCorrectionCount, 'correction') : null,
        r.late !== null ? `en retard de ${r.late} j` : null,
        // CS-20: past Scénario with no pinned scenario version = the scenario was never frozen.
        r.page.stage !== 'scenario' && r.page.handoff === null ? 'scénario jamais figé' : null,
        r.page.assignees.length === 0 ? 'sans main' : null,
      ].filter((w): w is string => w !== null);
      return { g, r, why };
    })
    .filter((b) => b.why.length > 0);
  const BLOCKED_MAX = 6; // ponytail: a fresh chapter's unassigned planches would otherwise flood the card
  const blockedSpansChapters = new Set(blocked.map((b) => b.g.chapter.id)).size > 1;

  const squares = groups.flatMap((g) => [
    ...g.rows.flatMap((r) =>
      Array.from({ length: r.width }, () => ({ color: STAGE_META[r.page.stage].color, title: STAGE_META[r.page.stage].label })),
    ),
    ...Array.from({ length: g.planned - g.numbered }, () => ({ color: 'var(--chip)', title: 'À venir' })),
  ]);

  function flash(message: string) {
    setStatus(message);
    window.setTimeout(() => setStatus((s) => (s === message ? null : s)), 3200);
  }

  async function addPlanche() {
    if (!chapter || busy) return;
    setError(null);
    setBusy(true);
    try {
      await createPage(slug, { chapterId: chapter.id });
      reload();
    } catch (e) {
      setError((e as { message?: string })?.message ?? "La planche n'a pas pu être ajoutée. Réessayez.");
    } finally {
      setBusy(false);
    }
  }

  /** CS-6 — the « Couverture » toggle rides the ordinary chapter PATCH. Optimistic, reverted on failure. */
  async function toggleCover(c: WorkspaceChapter) {
    setMenu(null);
    setError(null);
    const next = !c.hasCover;
    const previous = workspace;
    setWorkspace({ ...workspace, chapters: workspace.chapters.map((x) => (x.id === c.id ? { ...x, hasCover: next } : x)) });
    try {
      await updateChapter(c.id, { hasCover: next });
      flash(next ? 'Couverture activée' : 'Couverture retirée');
    } catch (e) {
      setWorkspace(previous);
      setError((e as { message?: string })?.message ?? 'La couverture n’a pas pu être modifiée. Réessayez.');
    }
  }

  // CS-7: an empty draft chapter goes; the server refuses the rest (cards inside, online), so the dialog says why first.
  async function removeChapter(c: WorkspaceChapter) {
    setConfirmDelete(null);
    setError(null);
    try {
      await deleteChapter(c.id);
      flash('Chapitre supprimé');
      reload();
    } catch (e) {
      setError((e as { message?: string })?.message ?? 'Le chapitre n’a pas pu être supprimé. Réessayez.');
    }
  }
  const deleteBlocker = (c: WorkspaceChapter) => {
    // PUB-1: a chapter once online is a record (readers, comments, likes), the API refuses it too.
    if (c.status === 'published' || c.firstPublishedAt) return 'Un chapitre déjà paru ne se supprime pas : dépubliez-le, il reste dans le projet.';
    if (c.status === 'scheduled') return 'Ce chapitre est programmé : annulez d’abord sa sortie depuis Publier.';
    const held = workspace.pages.filter((p) => p.chapterId === c.id).length;
    return held ? `Ce chapitre contient ${plural(held, 'planche')}. Déplacez-les ou supprimez-les d’abord.` : null;
  };

  const visibleGroups = groups
    .map((g) => ({ ...g, shown: g.rows.filter(matches) }))
    .filter((g) => filter === 'tout' || g.shown.length > 0);

  return (
    <div className="ep-tome">
      <div className="ep-tome-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div className="ep-eyebrow">Table de montage</div>
          <h1 className="ep-page-title" style={{ fontSize: 32 }}>
            Tout le tome
          </h1>
        </div>
        <div style={{ flex: 1 }} />
        <div className="ep-tome-filters" role="group" aria-label="Filtrer">
          <span aria-hidden="true" style={{ color: 'var(--muted2)' }}>
            Filtrer :
          </span>
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              className={`ep-tome-chip${f.key === 'corrections' ? ' ep-tome-chip--red' : ''}`}
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div role="alert" className="ep-tome-error">
          {error}
        </div>
      )}

      <div className="ep-tome-body">
        <section className="ep-tome-table" aria-label="Planches du tome">
          <div className="ep-tome-row ep-tome-colhead" aria-hidden="true">
            <span>Pl.</span>
            <span>Titre</span>
            <span>Étape</span>
            <span>La main</span>
            <span>Échéance</span>
            <span style={{ textAlign: 'right' }}>Fichiers</span>
          </div>

          {groups.length === 0 && <p className="ep-tome-empty">Ce projet n&apos;a pas encore de chapitre.</p>}
          {groups.length > 0 && visibleGroups.length === 0 && (
            <p className="ep-tome-empty">Aucune planche ne correspond à ce filtre.</p>
          )}

          {visibleGroups.map((g) => {
            const c = g.chapter;
            // A filter opens every chapter it matches in; the group row still folds it by hand.
            const open = expanded[c.id] ?? (filter !== 'tout' || !g.done || c.id === chapter?.id);
            const listId = `${ids}-ch-${c.id}`;
            const pct = g.planned ? Math.round((g.validated / g.planned) * 100) : 0;
            return (
              <div key={c.id} className="ep-tome-chapter">
                <div className="ep-tome-group">
                  <button
                    type="button"
                    className="ep-tome-group-toggle"
                    aria-expanded={open}
                    aria-controls={listId}
                    onClick={() => setExpanded((s) => ({ ...s, [c.id]: !open }))}
                  >
                    <Parts items={[`Ch. ${c.number}`, c.title]} />
                    <span className="ep-tome-group-meta">
                      <Parts items={[plural(g.numbered, 'planche'), g.done ? 'terminé' : plural(g.validated, 'validée')]} />
                    </span>
                    <span style={{ flex: 1 }} />
                    {!g.done && (
                      <span className="ep-tome-group-bar" aria-hidden="true">
                        <span style={{ width: `${pct}%` }} />
                      </span>
                    )}
                  </button>
                  {canWrite && (
                    <button
                      type="button"
                      className="ep-tome-group-more"
                      aria-label={`Options du chapitre ${c.number}`}
                      aria-haspopup="menu"
                      aria-expanded={menu?.chapter.id === c.id}
                      onClick={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        setMenu({ chapter: c, at: { x: r.right - 250, y: r.bottom + 4 } });
                      }}
                    >
                      <span aria-hidden="true">⋯</span>
                    </button>
                  )}
                </div>
                {open && (
                  <ul id={listId} className="ep-tome-list" aria-label={chapterLabel(c)}>
                    {g.shown.map((r) => (
                      <PlancheRow key={r.page.id} slug={slug} row={r} cover={!!c.hasCover && r === g.rows[0]} />
                    ))}
                  </ul>
                )}
              </div>
            );
          })}

          {canWrite && chapter && (
            <button type="button" className="ep-tome-add" disabled={busy} onClick={() => void addPlanche()}>
              ＋ Ajouter une planche
            </button>
          )}
        </section>

        <aside className="ep-tome-side" aria-label="Synthèse du tome" style={{ '--tome-side': `${aside.size}px` } as React.CSSProperties}>
          <Splitter {...aside} edge="start" label="Redimensionner la colonne de droite" minViewport={1100} />
          <section className="ep-tome-card" aria-labelledby={`${ids}-prog`}>
            <h2 id={`${ids}-prog`} className="ep-tome-card-head" style={{ marginBottom: 13 }}>
              Avancement du tome
            </h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }}>
              {PROGRESS.map((s) => {
                const n = reached(s);
                const red = s === 'valide';
                return (
                  <div key={s} style={{ display: 'contents' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>{STAGE_META[s].label}</span>
                      <b style={red ? { color: 'var(--red-text)' } : undefined}>
                        {n} / {planned}
                      </b>
                    </div>
                    <div className="ep-tome-meter">
                      <div style={{ width: `${planned ? (n / planned) * 100 : 0}%`, background: red ? 'var(--red)' : 'var(--ink)' }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="ep-tome-card ep-tome-card--dark" aria-labelledby={`${ids}-blk`}>
            <h2 id={`${ids}-blk`} className="ep-tome-card-head" style={{ color: 'var(--red-text)', marginBottom: 11 }}>
              Bloqué
            </h2>
            <div className="ep-tome-blocked-list">
              {blocked.length === 0 && <div style={{ opacity: 0.7 }}>Rien ne bloque.</div>}
              {blocked.slice(0, BLOCKED_MAX).map(({ g, r, why }) => (
                <Link
                  key={r.page.id}
                  href={`/projet/${slug}/revision/${r.page.id}`}
                  className="ep-tome-blocked"
                  aria-label={`${chapterLabel(g.chapter)}, planche ${num(r.from, r.to)} : ${why.join(', ')}`}
                >
                  <Parts
                    items={[
                      <>
                        {blockedSpansChapters && <span style={{ opacity: 0.6 }}>Ch. {g.chapter.number} </span>}
                        P.{num(r.from, r.to)}
                      </>,
                      why.join(', '),
                    ]}
                  />
                </Link>
              ))}
              {blocked.length > BLOCKED_MAX && (
                <div style={{ opacity: 0.7 }}>
                  + {blocked.length - BLOCKED_MAX} autre{blocked.length - BLOCKED_MAX > 1 ? 's' : ''}
                </div>
              )}
            </div>
          </section>

          <section className="ep-tome-card ep-tome-card--grow" aria-labelledby={`${ids}-dens`}>
            <h2 id={`${ids}-dens`} className="ep-tome-card-head" style={{ marginBottom: 11 }}>
              Densité du tome
            </h2>
            <div className="ep-tome-density" aria-hidden="true">
              {squares.map((s, i) => (
                <span key={i} className="ep-tome-dot" title={s.title} style={{ background: s.color }} />
              ))}
            </div>
            <div style={{ marginTop: 10, fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45 }}>
              Une case = une planche. La couleur suit l&apos;étape la plus avancée.
            </div>
          </section>
        </aside>
      </div>

      {menu && (
        <ContextMenu at={menu.at} label={`Options du chapitre ${menu.chapter.number}`} onClose={() => setMenu(null)} width={250}>
          <MenuHead title="Couverture" meta={menu.chapter.hasCover ? 'activée' : 'aucune'} />
          <div style={{ padding: '6px 0' }}>
            <MenuRow strong onClick={() => void toggleCover(menu.chapter)}>
              {menu.chapter.hasCover ? 'Retirer la couverture' : 'Ouvrir sur une couverture'}
            </MenuRow>
          </div>
          <MenuNote>La 1re page du chapitre, seule dans le lecteur.</MenuNote>
          {workspace.viewer.canManage && (
            // Deleting a chapter is the leadership's decision, like unpublishing it (the API enforces it).
            <div style={{ padding: '6px 0', borderTop: '1px solid var(--line)' }}>
              <MenuRow
                danger
                onClick={() => {
                  setConfirmDelete(menu.chapter);
                  setMenu(null);
                }}
              >
                Supprimer le chapitre
              </MenuRow>
            </div>
          )}
        </ContextMenu>
      )}
      {confirmDelete && (
        <ConfirmDialog
          title="Supprimer le chapitre ?"
          message={deleteBlocker(confirmDelete) ?? `« ${confirmDelete.title ?? `Chapitre ${confirmDelete.number}`} » quitte le tome. Cette action est définitive.`}
          blocked={!!deleteBlocker(confirmDelete)}
          confirmLabel="Supprimer le chapitre"
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => void removeChapter(confirmDelete)}
        />
      )}

      <Toast message={status} />
    </div>
  );
}

function PlancheRow({ slug, row: r, cover }: { slug: string; row: Row; cover: boolean }) {
  const p = r.page;
  const cur = rank(p.stage);
  const hot = r.corrections || r.late !== null || r.soon;
  const quiet = p.stage === 'scenario';
  const meta = STAGE_META[p.stage];
  const v = drawingVersion(p);
  const holder = p.assignees[0] ?? null;
  const double = p.fileTags.includes('double');
  const files = p.linkedFiles.length;
  const title = p.title.trim() || 'Sans titre';
  const due = r.late !== null ? 'En retard' : p.dueDate ? localDate(p.dueDate).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : null;
  const label = [
    `Planche ${num(r.from, r.to)} : ${title}`,
    meta.label,
    holder ? firstName(holder.displayName) : 'sans main',
    r.late !== null ? `en retard de ${r.late} j` : due ? `échéance ${due}` : null,
    plural(files, 'fichier'),
    p.openCorrectionCount ? plural(p.openCorrectionCount, 'correction') : null,
    double ? 'double' : null,
    cover ? 'couverture' : null,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <li>
      <Link
        href={`/projet/${slug}/revision/${p.id}`}
        aria-label={label}
        className={`ep-tome-row${r.corrections ? ' is-corrections' : ''}${quiet ? ' is-quiet' : ''}`}
      >
        <span className="ep-tome-num">
          {pad(r.from)}
          {r.to !== r.from && <span style={{ color: 'var(--muted2)' }}>–{pad(r.to)}</span>}
        </span>
        <span className="ep-tome-title">
          <span className="ep-tome-title-text">{title}</span>
          {p.openCorrectionCount > 0 && <span className="ep-tome-tag ep-tome-tag--red">{plural(p.openCorrectionCount, 'correction')}</span>}
          {double && <span className="ep-tome-tag ep-tome-tag--ink">Double</span>}
          {cover && <span className="ep-tome-tag ep-tome-tag--line">Couv.</span>}
        </span>
        <span className="ep-tome-stage">
          {PAGE_STAGES.map((s, i) => (
            <span
              key={s}
              className="ep-tome-seg"
              style={{ background: i < cur ? 'var(--stage-d)' : i > cur ? 'var(--line)' : hot ? 'var(--red)' : meta.color }}
            />
          ))}
          <span className="ep-tome-stage-label" style={hot ? { color: 'var(--red-text)' } : quiet ? { color: 'var(--muted2)' } : undefined}>
            {meta.label}
            {v > 1 ? ` v${v}` : ''}
          </span>
        </span>
        <span className="ep-tome-who">{holder ? firstName(holder.displayName) : '–'}</span>
        <span
          className="ep-tome-due"
          style={r.late !== null || r.soon ? { color: 'var(--red-text)', fontWeight: 700 } : due ? undefined : { color: 'var(--muted2)' }}
        >
          {due ?? '–'}
        </span>
        <span className="ep-tome-files">
          {/* Mobile only: the column head is hidden there, so the count needs its pictogram. */}
          <span className="ep-tome-files-icon">
            <FileTextIcon size={12} />
          </span>
          {files}
        </span>
      </Link>
    </li>
  );
}
