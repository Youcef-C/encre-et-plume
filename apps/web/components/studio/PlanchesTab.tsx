'use client';

// Studio · Planches — redesign 1B « Planches, chemin de fer »: the chapter's reading order as a strip
// of vignettes (stage colour underneath, doubles span two), the chapter rail on the left, the menus a
// vignette opens on right-click, drag to reorder, and the « À toi » bar. Replaces the CS-2 kanban.
import Parts from '../Parts';
import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { chapterPageNumbers, PAGE_STAGES, type PageStage, type WorkspacePage } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { buildSrcSet, createPage, deletePage, updateChapter, updatePage, updatePageStage } from '../../lib/api';
import { CaretDownIcon, PenIcon } from '../icons';
import ConfirmDialog from '../projet/ConfirmDialog';
import ContextMenu, { MenuHead, MenuNote, MenuRow, type MenuPoint } from './ContextMenu';
import DecoupageDialog from './DecoupageDialog';
import { useStudioProject } from './StudioProject';
import { daysUntil, memberRoles, relayStatus } from './relayStatus';
import './planches.css';

export const STAGE_META: Record<PageStage, { label: string; color: string }> = {
  scenario: { label: 'Scénario', color: 'var(--stage-a)' },
  nemu: { label: 'Nemu', color: 'var(--stage-b)' },
  corrections: { label: 'Corrections', color: 'var(--red)' },
  propre: { label: 'Propre', color: 'var(--stage-c)' },
  encrage: { label: 'Encrage', color: 'var(--stage-c)' },
  valide: { label: 'Validé', color: 'var(--green-pale)' }, // owner 2026-12-13: validated reads pale green
};

// « 3 planches à encrer » — what the holder still has to do, by stage.
const TODO_VERB: Record<PageStage, string> = {
  scenario: 'à écrire',
  nemu: 'à crayonner',
  corrections: 'à corriger',
  propre: 'à passer au propre',
  encrage: 'à encrer',
  valide: 'à relire',
};

const pad = (n: number) => String(n).padStart(2, '0');
const numLabel = (from: number, to: number) => (from === to ? pad(from) : `${pad(from)}–${pad(to)}`);
const firstName = (name: string) => name.split(' ')[0] ?? name;
// The tile's rendered width per grid breakpoint (8 / 4 / 3 columns, see planches.css): the browser picks
// the 320w thumb or the 1280w web derivative from it. A double spans two columns.
const ART_SIZES = '(max-width: 480px) 34vw, (max-width: 900px) 25vw, 13vw';
const DOUBLE_ART_SIZES = '(max-width: 480px) 67vw, (max-width: 900px) 50vw, 26vw';

/** The highest version among a planche's drawing files (« Nemu · v3 »). */
export function drawingVersion(p: WorkspacePage): number {
  return p.linkedFiles.filter((f) => f.type === 'dessin' || f.type === 'page').reduce((m, f) => Math.max(m, f.version), 0);
}

/**
 * The big chapter title, renamable in place (owner, 2026-12-13): a pencil button turns it into an input;
 * Enter or leaving the field saves, Escape cancels. Empty = « Sans titre » (the title is optional).
 */
function ChapterTitle({ title, canWrite, onRename }: { title: string | null; canWrite: boolean; onRename: (t: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title ?? '');
  const commit = () => {
    setEditing(false);
    const next = draft.trim();
    if (next !== (title ?? '')) onRename(next);
  };
  if (editing) {
    return (
      <input
        className="ep-planches-title-input"
        aria-label="Titre du chapitre"
        value={draft}
        maxLength={120}
        autoFocus
        placeholder="Sans titre"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') {
            setDraft(title ?? '');
            setEditing(false);
          }
        }}
      />
    );
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <h1 className="ep-page-title" style={{ fontSize: 34, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {title || 'Sans titre'}
      </h1>
      {canWrite && (
        <button
          type="button"
          className="ep-planches-rename"
          aria-label="Renommer le chapitre"
          title="Renommer le chapitre"
          onClick={() => {
            setDraft(title ?? '');
            setEditing(true);
          }}
        >
          <PenIcon size={15} />
        </button>
      )}
    </div>
  );
}

type Menu =
  | { kind: 'page'; at: MenuPoint; page: WorkspacePage; view: 'root' | 'stage' | 'type' | 'main' | 'move' }
  | { kind: 'add'; at: MenuPoint };

export default function PlanchesTab() {
  const router = useRouter();
  const { account } = useSession();
  const { slug, workspace, reload, chapter, chapterPages } = useStudioProject();
  const canWrite = workspace.viewer.canWrite;
  const me = account?.id ?? null;

  const [menu, setMenu] = useState<Menu | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // « À toi » band (owner 2026-12-13): expandable list of the planches you hold, with their statuses;
  // hovering a row spotlights that planche in the strip.
  const [atoiOpen, setAtoiOpen] = useState(false);
  const [spotId, setSpotId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<WorkspacePage | null>(null);
  const [decoupage, setDecoupage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A private drawing's signed URLs live minutes (F-10); a lazy vignette scrolled into view later can
  // find them expired. A failed image falls back to the hatch (never a blank tile), and the workspace is
  // refetched for fresh signatures, at most once a minute. Keyed by URL: a new signature tries again.
  const [failedArt, setFailedArt] = useState<ReadonlySet<string>>(() => new Set());
  const artRetryAt = useRef(0);
  const onArtError = (thumb: string) => {
    setFailedArt((s) => new Set(s).add(thumb));
    if (Date.now() - artRetryAt.current < 60_000) return;
    artRetryAt.current = Date.now();
    reload();
  };
  // Owner 2026-12-13: the chapter rail is resizable (side by side from 901px; stacked below).

  const numbers = useMemo(() => chapterPageNumbers(chapterPages), [chapterPages]);
  const totalNumbered = numbers.length ? numbers[numbers.length - 1]!.to : 0;
  const planned = chapter ? Math.max(chapter.targetPages ?? 0, totalNumbered) : 0;
  const held = chapterPages.filter((p) => p.assignees[0]?.accountId === me && p.stage !== 'valide');
  const myRoles = memberRoles(workspace.members.find((m) => m.accountId === me));
  const chQs = chapter ? `ch=${chapter.number}` : '';

  const atelierHref = (p: WorkspacePage) => `/projet/${slug}/revision/${p.id}`;
  const editorHref = (p: WorkspacePage) => `/projet/${slug}/editeur/${p.id}`;

  async function run(fn: () => Promise<unknown>) {
    setMenu(null);
    setError(null);
    setBusy(true);
    try {
      await fn();
      reload();
    } catch (e) {
      const err = e as { status?: number; message?: string; body?: { unresolved?: number } };
      setError(
        err.status === 409
          ? 'Des corrections ouvertes empêchent le passage en Validé.'
          : err.status === 403
            ? "Vous n'avez pas le droit de faire cela sur ce projet."
            : "L'action n'a pas abouti. Réessayez.",
      );
    } finally {
      setBusy(false);
    }
  }

  const placeAfter = (index: number) => async (created: WorkspacePage) => updatePage(created.id, { position: index + 2 });

  function openPageMenu(e: React.MouseEvent | React.KeyboardEvent, page: WorkspacePage) {
    e.preventDefault();
    const at =
      'clientX' in e && e.clientX
        ? { x: e.clientX, y: e.clientY }
        : (() => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            return { x: r.left + 8, y: r.bottom - 8 };
          })();
    setSelectedId(page.id);
    setMenu({ kind: 'page', at, page, view: 'root' });
  }

  function onDrop(target: WorkspacePage) {
    if (!dragId || dragId === target.id) return setDragId(null);
    const toIndex = chapterPages.findIndex((p) => p.id === target.id);
    const id = dragId;
    setDragId(null);
    void run(() => updatePage(id, { position: toIndex + 1 }));
  }

  const canDelete = (p: WorkspacePage) => workspace.viewer.canManage || (p.createdById !== null && p.createdById === me);

  return (
    <div className="ep-planches">

      {/* ── Strip ── */}
      <section className="ep-planches-main" aria-label="Chemin de fer">
        {!chapter ? (
          <div style={{ padding: 28, fontSize: 13, color: 'var(--muted)' }}>
            Ce projet n&apos;a pas encore de chapitre.
          </div>
        ) : (
          <>
            <div className="ep-planches-head">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <div className="ep-eyebrow">Chapitre {chapter.number}</div>
                <ChapterTitle
                  key={chapter.id}
                  title={chapter.title}
                  canWrite={canWrite}
                  onRename={(title) => run(() => updateChapter(chapter.id, { title }))}
                />
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  <Parts
                    peers
                    items={[
                      <>
                        <b>{totalNumbered}</b> planche{totalNumbered > 1 ? 's' : ''}
                      </>,
                      chapterPages.some((p) => p.fileTags.includes('double')) && (
                        <>
                          <b>{chapterPages.filter((p) => p.fileTags.includes('double')).length}</b> double(s)
                        </>
                      ),
                    ]}
                  />
                </div>
              </div>
              <div style={{ flex: 1 }} />
              <Link href={`/projet/${slug}?tab=infos&view=chapitre&${chQs}`} className="ep-btn-secondary ep-planches-headbtn">
                Fiche du chapitre ›
              </Link>
              <div className="ep-planches-views" role="group" aria-label="Vue">
                <span aria-current="true">Chemin de fer</span>
                <Link href={`/projet/${slug}/arrangement?${chQs}`}>Table</Link>
                {chapterPages.length > 0 ? (
                  <Link href={atelierHref(held[0] ?? chapterPages.find((p) => p.id === selectedId) ?? chapterPages[0]!)}>Atelier</Link>
                ) : (
                  <span aria-disabled="true">Atelier</span>
                )}
              </div>
            </div>

            <div className="ep-planches-legend">
              <span style={{ color: 'var(--ink)' }}>Étapes :</span>
              {(['scenario', 'nemu', 'corrections', 'encrage', 'valide'] as const).map((s) => (
                <span key={s} className="ep-planches-legend-item">
                  <span style={{ background: STAGE_META[s].color }} />
                  {STAGE_META[s].label}
                </span>
              ))}
              <span className="ep-planches-hint">
                <Parts peers items={['Clic = ouvrir', 'clic droit = menu', 'glisser = réordonner']} />
              </span>
            </div>

            {error && (
              <div role="alert" className="ep-planches-error">
                {error}
              </div>
            )}

            <ol className="ep-planches-grid" aria-label={`Planches du chapitre ${chapter.number}`}>
              {chapterPages.map((p, i) => {
                const n = numbers[i]!;
                const double = p.fileTags.includes('double');
                const meta = STAGE_META[p.stage];
                const holder = p.assignees[0] ?? null;
                const v = drawingVersion(p);
                const art = p.art && !failedArt.has(p.art.thumb) ? p.art : null;
                const corrections = p.stage === 'corrections' || p.openCorrectionCount > 0;
                // Owner 2026-12-13: no « · » — the stage leads (its colour, bold), the details follow lighter.
                const captionParts = [
                  meta.label,
                  double ? 'double' : null,
                  p.kind === 'pleine' ? 'pleine page' : p.kind === 'intercalaire' ? 'intercalaire' : null,
                  v > 1 ? `v${v}` : null,
                  holder ? firstName(holder.displayName) : null,
                ].filter((x): x is string => !!x);
                const caption = captionParts.join(', ');
                return (
                  <li
                    key={p.id}
                    className={`ep-planches-cell${double ? ' ep-planches-cell--double' : ''}`}
                    onDragOver={(e) => canWrite && dragId && e.preventDefault()}
                    onDrop={() => onDrop(p)}
                  >
                    <Link
                      href={atelierHref(p)}
                      draggable={canWrite}
                      onDragStart={() => setDragId(p.id)}
                      onDragEnd={() => setDragId(null)}
                      onContextMenu={(e) => openPageMenu(e, p)}
                      onKeyDown={(e) => {
                        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) openPageMenu(e, p);
                      }}
                      aria-label={`Planche ${numLabel(n.from, n.to)} : ${caption}${p.openCorrectionCount ? `, ${p.openCorrectionCount} corrections` : ''}`}
                      className={[
                        'ep-planches-thumb',
                        p.stage === 'scenario' ? 'is-scenario' : '',
                        corrections ? 'is-corrections' : '',
                        p.stage === 'valide' && !p.openCorrectionCount ? 'is-valid' : '',
                        p.kind === 'pleine' ? 'is-pleine' : '',
                        p.kind === 'intercalaire' ? 'is-intercalaire' : '',
                        art ? 'has-art' : '',
                        selectedId === p.id ? 'is-selected' : '',
                        spotId === p.id ? 'is-spot' : '',
                        dragId === p.id ? 'is-dragging' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      style={{ borderBottomColor: meta.color }}
                    >
                      {art && (
                        // Owner 2026-12-15: the linked artwork in place of the hatch (F-10 derivatives, a
                        // plain lazy <img> + srcset, no next/image). Decorative: the link's label names it.
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          className="ep-planches-art"
                          src={art.thumb}
                          srcSet={buildSrcSet(art)}
                          sizes={double ? DOUBLE_ART_SIZES : ART_SIZES}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          draggable={false}
                          onError={() => onArtError(art.thumb)}
                        />
                      )}
                      <span className="ep-planches-num">{numLabel(n.from, n.to)}</span>
                      {double && <span className="ep-planches-badge">Double</span>}
                      {p.openCorrectionCount > 0 && <span className="ep-planches-count">{p.openCorrectionCount}</span>}
                      {double && <span className="ep-planches-fold" aria-hidden="true" />}
                      {holder && (
                        <span className="ep-planches-holder" title={holder.displayName} aria-hidden="true">
                          {holder.avatar && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={holder.avatar} alt="" />
                          )}
                        </span>
                      )}
                    </Link>
                    <div className={`ep-planches-caption${corrections ? ' is-red' : p.stage === 'valide' ? ' is-valid' : p.stage === 'scenario' ? ' is-quiet' : ''}`}><Parts items={captionParts} /></div>
                  </li>
                );
              })}

              {canWrite && (
                <li className="ep-planches-cell">
                  <button
                    type="button"
                    className="ep-planches-add"
                    aria-haspopup="menu"
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setMenu({ kind: 'add', at: { x: r.left, y: r.bottom + 4 } });
                    }}
                    disabled={busy}
                  >
                    ＋
                  </button>
                  <div className="ep-planches-caption is-quiet">Ajouter</div>
                </li>
              )}

              {planned > totalNumbered && (
                <li className="ep-planches-cell" aria-label={`Planches ${totalNumbered + 1} à ${planned} à venir`}>
                  <div className="ep-planches-tocome" />
                  <div className="ep-planches-caption is-quiet">
                    {numLabel(totalNumbered + 1, planned)} à venir
                  </div>
                </li>
              )}
            </ol>

            <div style={{ flex: 1 }} />
            <div className="ep-planches-atoi-wrap">
              {atoiOpen && held.length > 0 && (
                <ul id="ep-planches-atoi-list" className="ep-planches-atoi-list" aria-label="Planches qui t’attendent">
                  {held.map((p) => {
                    const n = numbers[chapterPages.indexOf(p)]!;
                    const st = relayStatus(p, myRoles);
                    const days = p.dueDate ? daysUntil(p.dueDate) : null;
                    const due =
                      days === null ? null : days < 0 ? `En retard de ${-days} j` : days === 0 ? 'Pour aujourd’hui' : `Dans ${days} j`;
                    return (
                      <li
                        key={p.id}
                        className="ep-planches-atoi-row"
                        onMouseEnter={() => setSpotId(p.id)}
                        onMouseLeave={() => setSpotId(null)}
                        onFocus={() => setSpotId(p.id)}
                        onBlur={() => setSpotId(null)}
                      >
                        <span className="ep-planches-atoi-row-num">{numLabel(n.from, n.to)}</span>
                        <Link href={atelierHref(p)} className="ep-planches-atoi-row-title">
                          {p.title || 'Sans titre'}
                        </Link>
                        <span className="ep-planches-atoi-row-stage">
                          <i aria-hidden="true" style={{ background: STAGE_META[p.stage].color }} />
                          {STAGE_META[p.stage].label}
                        </span>
                        <span className={`ep-planches-atoi-row-status${st.alert ? ' is-alert' : ''}`}>
                          {st.count ? <Parts items={[st.label, st.count]} /> : st.label}
                        </span>
                        <span className={`ep-planches-atoi-row-due${days !== null && days <= 1 ? ' is-alert' : ''}`}>
                          {due ?? 'Sans échéance'}
                        </span>
                        <span className="ep-planches-atoi-row-actions">
                          <Link href={editorHref(p)} className="ep-planches-atoi-ghost">
                            Scénario
                          </Link>
                          <Link href={atelierHref(p)} className="ep-planches-atoi-ghost">
                            Ouvrir
                          </Link>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="ep-planches-atoi">
                {held.length > 0 ? (
                  <>
                    <button
                      type="button"
                      className="ep-planches-atoi-toggle"
                      aria-expanded={atoiOpen}
                      aria-controls="ep-planches-atoi-list"
                      onClick={() => setAtoiOpen((o) => !o)}
                    >
                      <span className="ep-planches-atoi-label">À toi</span>
                      <span className="ep-planches-atoi-what">
                        {held.length} planche{held.length > 1 ? 's' : ''}{' '}
                        {held.every((p) => p.stage === held[0]!.stage) ? TODO_VERB[held[0]!.stage] : 'à traiter'}
                      </span>
                      <span className="ep-planches-atoi-nums">
                        <Parts peers items={held.map((p) => numLabel(numbers[chapterPages.indexOf(p)]!.from, numbers[chapterPages.indexOf(p)]!.to))} />
                      </span>
                      <span className="ep-planches-atoi-more">
                        {atoiOpen ? 'Masquer' : 'Voir le détail'}
                        <CaretDownIcon size={12} className="ep-planches-atoi-caret" />
                      </span>
                    </button>
                    <div style={{ flex: '1 1 auto', minWidth: 12 }} />
                    <Link href={editorHref(held[0]!)} className="ep-planches-atoi-ghost">
                      Scénario de la planche
                    </Link>
                    <Link href={atelierHref(held[0]!)} className="ep-btn-primary" style={{ textDecoration: 'none', whiteSpace: 'nowrap' }}>
                      Ouvrir la planche {numLabel(numbers[chapterPages.indexOf(held[0]!)]!.from, numbers[chapterPages.indexOf(held[0]!)]!.to)}
                    </Link>
                  </>
                ) : (
                  <>
                    <span className="ep-planches-atoi-label">À toi</span>
                    <span className="ep-planches-atoi-nums">Aucune planche ne t&apos;attend sur ce chapitre.</span>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </section>

      {/* ── Menus (drawn under the screen in the redesign) ── */}
      {menu?.kind === 'page' && (() => {
        const p = menu.page;
        const idx = chapterPages.findIndex((x) => x.id === p.id);
        const n = numbers[idx];
        const label = n ? `Planche ${numLabel(n.from, n.to)}` : 'Planche';
        const v = drawingVersion(p);
        const close = () => setMenu(null);
        const view = (to: 'root' | 'stage' | 'type' | 'main' | 'move') => setMenu({ ...menu, view: to });
        const otherChapters = workspace.chapters.filter((c) => c.id !== p.chapterId);
        return (
          <ContextMenu at={menu.at} label={label} onClose={close} width={menu.view === 'root' ? 268 : 250}>
            {menu.view === 'root' && (
              <>
                <MenuHead title={label} meta={<Parts items={[STAGE_META[p.stage].label, v ? `v${v}` : null]} />} />
                <div style={{ padding: '6px 0' }}>
                  <MenuRow strong onClick={() => router.push(atelierHref(p))}>
                    Ouvrir la planche
                  </MenuRow>
                  <MenuRow onClick={() => router.push(editorHref(p))} hint="cases">
                    Scénario de la planche
                  </MenuRow>
                  <MenuRow onClick={() => router.push(`/projet/${slug}?tab=scenario&${chQs}`)} hint="texte continu">
                    Scénario du chapitre
                  </MenuRow>
                  <MenuRow onClick={() => router.push(atelierHref(p))} hint={p.openCorrectionCount || undefined} hintRed>
                    Voir les corrections
                  </MenuRow>
                  {canWrite && (
                    <>
                      <MenuRow sep onClick={() => view('stage')} hint="›">
                        Changer d&apos;étape
                      </MenuRow>
                      <MenuRow
                        onClick={() => view('type')}
                        hint={`${p.fileTags.includes('double') ? 'double' : p.kind === 'pleine' ? 'pleine' : p.kind === 'intercalaire' ? 'intercalaire' : 'simple'} ›`}
                      >
                        Type de page
                      </MenuRow>
                      <MenuRow onClick={() => view('main')} hint={`${p.assignees[0] ? firstName(p.assignees[0].displayName) : 'sans main'} ›`}>
                        Passer la main
                      </MenuRow>
                      <MenuRow onClick={() => view('move')} disabled={otherChapters.length === 0} hint="›">
                        Déplacer vers un chapitre
                      </MenuRow>
                      <MenuRow
                        sep
                        onClick={() => run(async () => placeAfter(idx)(await createPage(slug, { chapterId: p.chapterId })))}
                      >
                        Insérer une planche après
                      </MenuRow>
                      <MenuRow
                        onClick={() =>
                          run(async () =>
                            placeAfter(idx)(await createPage(slug, { chapterId: p.chapterId, title: `${p.title} (copie)`, stage: p.stage })),
                          )
                        }
                      >
                        Dupliquer
                      </MenuRow>
                      {canDelete(p) && (
                        <MenuRow
                          danger
                          onClick={() => {
                            close();
                            setConfirmDelete(p);
                          }}
                        >
                          Supprimer la planche
                        </MenuRow>
                      )}
                    </>
                  )}
                </div>
              </>
            )}
            {menu.view === 'stage' && (
              <>
                <MenuHead title={<Parts items={['Étape', label.replace('Planche ', 'pl. ')]} />} />
                <div style={{ padding: '6px 0' }}>
                  <MenuRow onClick={() => view('root')}>‹ Retour</MenuRow>
                  {PAGE_STAGES.map((s) => {
                    const blocked = s === 'valide' && p.openCorrectionCount > 0;
                    return (
                      <MenuRow
                        key={s}
                        disabled={blocked || s === p.stage}
                        hint={s === p.stage ? 'actuelle' : blocked ? 'bloqué' : undefined}
                        hintRed={s === p.stage && s === 'corrections'}
                        onClick={() => run(() => updatePageStage(p.id, s))}
                      >
                        <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: '50%', background: STAGE_META[s].color }} />
                        {STAGE_META[s].label}
                      </MenuRow>
                    );
                  })}
                </div>
                {p.openCorrectionCount > 0 && (
                  <MenuNote>
                    <span style={{ color: 'var(--red-text)', fontWeight: 700 }}>
                      {p.openCorrectionCount} correction{p.openCorrectionCount > 1 ? 's' : ''} ouverte{p.openCorrectionCount > 1 ? 's' : ''} empêche
                      {p.openCorrectionCount > 1 ? 'nt' : ''} le passage en Validé.
                    </span>
                  </MenuNote>
                )}
              </>
            )}
            {menu.view === 'type' && (
              <>
                <MenuHead title="Type de page" />
                <div style={{ padding: '6px 0' }}>
                  <MenuRow onClick={() => view('root')}>‹ Retour</MenuRow>
                  {(
                    [
                      { key: 'simple', label: 'Page simple', icon: <span className="ep-pagetype ep-pagetype--simple" /> },
                      { key: 'double', label: 'Double page', icon: <span className="ep-pagetype ep-pagetype--double" /> },
                      { key: 'pleine', label: 'Pleine page', icon: <span className="ep-pagetype ep-pagetype--pleine" /> },
                      { key: 'intercalaire', label: 'Intercalaire', icon: <span className="ep-pagetype ep-pagetype--intercalaire" /> },
                    ] as const
                  ).map((t) => {
                    const current = p.fileTags.includes('double') ? 'double' : p.kind;
                    return (
                      <MenuRow
                        key={t.key}
                        strong={current === t.key}
                        hint={current === t.key ? 'actuel' : undefined}
                        onClick={() =>
                          current === t.key
                            ? close()
                            : run(() =>
                                updatePage(p.id, {
                                  kind: t.key === 'double' ? 'simple' : t.key,
                                  fileTags:
                                    t.key === 'double'
                                      ? [...p.fileTags.filter((f) => f !== 'double'), 'double']
                                      : p.fileTags.filter((f) => f !== 'double'),
                                }),
                              )
                        }
                      >
                        <span aria-hidden="true">{t.icon}</span>
                        {t.label}
                      </MenuRow>
                    );
                  })}
                </div>
                <MenuNote>Passer en double occupe deux numéros et renumérote la suite.</MenuNote>
              </>
            )}
            {menu.view === 'main' && (
              <>
                <MenuHead title={<Parts items={['Passer la main', label.replace('Planche ', 'pl. ')]} />} />
                <div style={{ padding: '6px 0' }}>
                  <MenuRow onClick={() => view('root')}>‹ Retour</MenuRow>
                  {workspace.members.map((m) => {
                    const isHolder = p.assignees[0]?.accountId === m.accountId;
                    return (
                      <MenuRow
                        key={m.accountId}
                        strong={isHolder}
                        hint={isHolder ? 'a la main' : undefined}
                        onClick={() => (isHolder ? close() : run(() => updatePage(p.id, { assigneeIds: [m.accountId] })))}
                      >
                        <span aria-hidden="true" className="ep-planches-dot-avatar" />
                        {m.displayName}
                      </MenuRow>
                    );
                  })}
                  <MenuRow sep disabled={!p.assignees.length} onClick={() => run(() => updatePage(p.id, { assigneeIds: [] }))}>
                    Laisser sans main
                  </MenuRow>
                </div>
              </>
            )}
            {menu.view === 'move' && (
              // Owner 2026-12-15 (induced deviation, not drawn): R2-5's chapter move, styled like « Changer
              // d'étape ». The server checks the chapter is this project's and appends the planche (R8-1).
              <>
                <MenuHead title={<Parts items={['Déplacer', label.replace('Planche ', 'pl. ')]} />} />
                <div style={{ padding: '6px 0' }}>
                  <MenuRow onClick={() => view('root')}>‹ Retour</MenuRow>
                  {otherChapters.map((c) => (
                    <MenuRow key={c.id} onClick={() => run(() => updatePage(p.id, { chapterId: c.id }))}>
                      <Parts items={[`Ch. ${c.number}`, c.title]} />
                    </MenuRow>
                  ))}
                </div>
                <MenuNote>La planche se place à la fin du chapitre choisi.</MenuNote>
              </>
            )}
          </ContextMenu>
        );
      })()}

      {menu?.kind === 'add' && chapter && (
        <ContextMenu at={menu.at} label="Ajouter" onClose={() => setMenu(null)} width={250}>
          <MenuHead title="Ajouter" />
          <div style={{ padding: '6px 0' }}>
            <MenuRow strong onClick={() => run(() => createPage(slug, { chapterId: chapter.id }))}>
              À la fin du chapitre
            </MenuRow>
            <MenuRow
              disabled={!selectedId}
              onClick={() => {
                const idx = chapterPages.findIndex((x) => x.id === selectedId);
                void run(async () => placeAfter(idx)(await createPage(slug, { chapterId: chapter.id })));
              }}
            >
              Après la planche sélectionnée
            </MenuRow>
            <MenuRow
              hint="×4"
              onClick={() =>
                run(async () => {
                  for (let i = 0; i < 4; i++) await createPage(slug, { chapterId: chapter.id });
                })
              }
            >
              Plusieurs planches
            </MenuRow>
            <MenuRow
              onClick={() => {
                setMenu(null);
                setDecoupage(true);
              }}
            >
              Découper depuis le scénario du chapitre
            </MenuRow>
            <MenuRow sep onClick={() => router.push(`/projet/${slug}?tab=fichiers&${chQs}`)}>
              Importer des images
            </MenuRow>
          </div>
          <MenuNote>« Découper » lit la prose du chapitre et propose une planche par bloc.</MenuNote>
        </ContextMenu>
      )}

      {decoupage && chapter && (
        <DecoupageDialog
          chapterId={chapter.id}
          firstNumber={totalNumbered + 1}
          scenarioHref={`/projet/${slug}?tab=scenario&${chQs}`}
          onClose={() => setDecoupage(false)}
          onDone={() => {
            setDecoupage(false);
            reload();
          }}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          title="Supprimer la planche ?"
          message={`« ${confirmDelete.title} » et ses liens de fichiers seront retirés du chapitre. Cette action est définitive.`}
          confirmLabel="Supprimer la planche"
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => {
            const p = confirmDelete;
            setConfirmDelete(null);
            void run(() => deletePage(p.id));
          }}
        />
      )}
    </div>
  );
}
