'use client';

// Studio 3A « Étape 0 · Projets » (route /projets) — replica of `Studio - Directions.dc.html` #3a:
// eyebrow « Studio · mes projets », title « Ce que tu produis », Importer + « Trier : activité ▾ », then
// one table (Projet · À faire · Avancement · Publication · Action) of the active projects and collections,
// the « ＋ Nouveau projet » row, and the « Archivés · N » list. Every row keeps ONE visible action
// (Ouvrir / Restaurer); everything else goes through the row's « ⋯ » menu.
// CS-12: « Importer » opens ImportProjectDialog (planche images → a new manga project); the ⋯ menu's
// « Dupliquer » (any member; a private solo draft: the structure and their own files) and « Exporter le projet »
// (the sources archive) run as background jobs. Induced deviations: a title search and « Type » /
// « Statut » filters (the story's search + filters; the redesign draws only « Trier »), auto-applied and
// kept in the URL. Not in this package: « Retirer de la vitrine » and a project's « Supprimer » in this menu
// (CS-16 deletes from the Studio's Infos); a collection's Supprimer uses its existing DELETE.
// Standalone illustrations are not listed (`type: 'studio'`): the redesign's table holds projects and
// collections only; an illustration stays reachable from the profile portfolio / gallery.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import type { MyProjectItem, MyProjectsQuery, MyProjectsResponse, ProjectSort, ProjectStatusFilter, ProjectTypeFilter } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import {
  archiveProject,
  createProjectExport,
  deleteCollection,
  duplicateProject,
  getMyProjects,
  restoreProject,
  updateCollection,
  updateProjectInfo,
} from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { downloadFile, runProjectJob } from '../../lib/projectJobs';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import ImportProjectDialog from './ImportProjectDialog';
import { ratingLabel } from '../../lib/work';
import { EyeIcon, HeartIcon, StarIcon } from '../icons';
import { coverStyle } from '../../lib/cover';
import OverflowMenu from '../OverflowMenu';
import Parts from '../Parts';
import OnBrandSelect from '../form/OnBrandSelect';
import './projets.css';

const SORTS: { value: ProjectSort; label: string }[] = [
  { value: 'activite', label: 'Trier : activité' },
  { value: 'titre', label: 'Trier : titre' },
  { value: 'creation', label: 'Trier : création' },
];

// CS-12 filters (induced): the 3A table holds projects and collections, so « Type » narrows those.
const TYPES: { value: ProjectTypeFilter; label: string }[] = [
  { value: 'studio', label: 'Tous les types' },
  { value: 'manga', label: 'Manga' },
  { value: 'histoire', label: 'Histoire' },
  { value: 'collections', label: 'Collections' },
];
const STATUSES: { value: ProjectStatusFilter; label: string }[] = [
  { value: 'tous', label: 'Tous les statuts' },
  { value: 'en-cours', label: 'En cours' },
  { value: 'en-pause', label: 'En pause' },
  { value: 'publies', label: 'Publiés' },
];
const pick = <T extends string>(options: { value: T }[], raw: string | null, fallback: T): T =>
  options.some((o) => o.value === raw) ? (raw as T) : fallback;

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;

function openHref(item: MyProjectItem): string {
  if (item.kind === 'collection') return `/collection/${item.id}/gerer`;
  return `/projet/${item.slug ?? item.id}`;
}

function metaLine(item: MyProjectItem, archived: boolean): ReactNode {
  if (item.kind === 'collection') return <Parts lead items={['Collection', plural(item.illustrationCount ?? 0, 'illustration')]} />;
  const ch = item.currentChapter;
  if (archived) return ch ? `Abandonné en Ch. ${ch.number}` : 'Abandonné';
  const members = plural(item.memberCount ?? 1, 'membre');
  return ch ? <Parts lead items={[`Ch. ${ch.number}`, ch.title, members]} /> : members;
}

const nf = (n: number) => n.toLocaleString('fr-FR');

/** Induced deviation: the redesign draws no counters on « mes projets ». Views / likes / favorites, then « N avis » and
 *  « R / 5 » exactly as the work page shows them (0 included). Only once the
 *  row has been public (online, or counters earned before an archive). Icons come with their own accessible name. */
function Counters({ item }: { item: MyProjectItem }) {
  const st = item.stats;
  if (!st || !(item.online || st.views + st.likes + (st.favorites ?? 0) + st.reviews > 0)) return null;
  const one = (n: number, singular: string, plural: string) => `${nf(n)} ${n > 1 ? plural : singular}`;
  const counter = (icon: ReactNode, n: number, label: string) => (
    <span key={label} role="img" aria-label={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      {icon}
      <span aria-hidden="true">{nf(n)}</span>
    </span>
  );
  return (
    <span className="ep-projets-counters" style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px', fontSize: 11, color: 'var(--muted2)' }}>
      {counter(<EyeIcon size={12} aria-hidden="true" />, st.views, one(st.views, 'vue', 'vues'))}
      {counter(<HeartIcon size={12} aria-hidden="true" />, st.likes, `${nf(st.likes)} j\u2019aime`)}
      {st.favorites !== null && counter(<StarIcon size={12} aria-hidden="true" />, st.favorites, one(st.favorites, 'favori', 'favoris'))}
      <span role="img" aria-label={one(st.reviews, 'avis', 'avis')}><b aria-hidden="true">{nf(st.reviews)}</b><span aria-hidden="true"> avis</span></span>
      <span role="img" aria-label={`Note moyenne ${ratingLabel(st.rating ?? 0)} sur 5`}>
        <b aria-hidden="true">{ratingLabel(st.rating ?? 0)}</b>
        <span aria-hidden="true"> / 5</span>
      </span>
    </span>
  );
}

function publication(item: MyProjectItem): { label: string; strong: boolean } {
  if (item.readyToPublish) return { label: 'Prêt à publier', strong: true };
  if (item.publishedChapter != null) return { label: `Ch. ${item.publishedChapter} en ligne`, strong: false };
  return { label: item.online ? 'En ligne' : 'Jamais publié', strong: false };
}

/** « Ouvrir » is dark while the row still asks for something (cards in flight, a chapter to publish). */
function hasWork(item: MyProjectItem): boolean {
  if (item.kind !== 'project') return false;
  const total = item.pageCount ?? 0;
  return total === 0 || (item.validatedCount ?? 0) < total || !!item.readyToPublish || (item.heldByMe ?? 0) > 0;
}

/** A menu row — same idiom as OverflowMenu's MenuItem, at the redesign's 7px/14px rhythm. */
function MenuLink({ href, children, label }: { href: string; children: React.ReactNode; label?: string }) {
  return (
    <Link href={href} role="menuitem" aria-label={label} className="ep-menu-item ep-projets-menu-item">
      {children}
    </Link>
  );
}
function MenuButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="menuitem" className="ep-menu-item ep-projets-menu-item" onClick={onClick}>
      {children}
    </button>
  );
}

/** Two-step delete inside the menu: the first click arms it, the second deletes. Unmounts with the menu,
 *  so closing the menu disarms it. */
function DeleteItem({ onConfirm }: { onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  if (!armed) {
    return (
      <button
        type="button"
        role="menuitem"
        className="ep-menu-item ep-menu-item--danger ep-projets-menu-item"
        style={{ fontWeight: 700 }}
        onClick={() => setArmed(true)}
      >
        Supprimer
      </button>
    );
  }
  return (
    <div style={{ padding: '4px 10px 6px' }}>
      <button type="button" role="menuitem" className="ep-btn-danger" style={{ width: '100%', fontSize: 12 }} onClick={onConfirm} autoFocus>
        Confirmer la suppression
      </button>
    </div>
  );
}

interface RowActions {
  onArchive: (item: MyProjectItem) => void;
  onRestore: (item: MyProjectItem) => void;
  onRenamed: (id: string, title: string) => void;
  onDeleteCollection: (item: MyProjectItem) => void;
  onDuplicate: (item: MyProjectItem) => void;
  onExport: (item: MyProjectItem) => void;
}

function RowMenu({
  item,
  archived,
  onRename,
  actions,
}: {
  item: MyProjectItem;
  archived: boolean;
  onRename: () => void;
  actions: RowActions;
}) {
  const slug = item.slug ?? item.id;
  return (
    <OverflowMenu
      label={`Actions pour ${item.title}`}
      width={270}
      triggerStyle={{ fontSize: 12, fontWeight: 700, padding: '8px 11px', minWidth: 'var(--ep-tap, 34px)', minHeight: 'var(--ep-tap, 32px)' }}
    >
      {(close) => {
        const groups: React.ReactNode[][] = [];
        const renameItem = (
          <MenuButton
            key="rename"
            onClick={() => {
              close();
              onRename();
            }}
          >
            Renommer
          </MenuButton>
        );
        if (item.kind === 'collection') {
          groups.push([
            <MenuLink key="open" href={openHref(item)}>
              <b>Ouvrir la collection</b>
            </MenuLink>,
          ]);
          groups.push([renameItem]);
          groups.push([
            <DeleteItem
              key="delete"
              onConfirm={() => {
                close();
                actions.onDeleteCollection(item);
              }}
            />,
          ]);
        } else {
          groups.push([
            <MenuLink key="open" href={openHref(item)}>
              <b>Ouvrir le projet</b>
            </MenuLink>,
            item.workSlug ? (
              <MenuLink key="public" href={`/oeuvre/${item.workSlug}`}>
                Voir la page publique
              </MenuLink>
            ) : (
              <button key="public" type="button" role="menuitem" disabled className="ep-menu-item ep-projets-menu-item">
                Voir la page publique<span className="ep-projets-menu-count">Pas encore publiée</span>
              </button>
            ),
            <MenuLink key="tome" href={`/projet/${slug}/arrangement`} label={`Tout le tome, ${plural(item.pageCount ?? 0, 'planche')}`}>
              Tout le tome<span className="ep-projets-menu-count">{plural(item.pageCount ?? 0, 'planche')}</span>
            </MenuLink>,
            <MenuLink key="members" href={`/projet/${slug}?tab=groupe`} label={`Membres & rôles, ${plural(item.memberCount ?? 1, 'membre')}`}>
              Membres &amp; rôles<span className="ep-projets-menu-count">{item.memberCount ?? 1}</span>
            </MenuLink>,
          ]);
          // Renommer, Dupliquer, Exporter le projet: one group, as drawn.
          const life: React.ReactNode[] = [];
          if (item.canWrite) life.push(renameItem);
          // Any member: the copy is a private solo draft of the structure and their own files.
          life.push(
            <MenuButton
              key="duplicate"
              onClick={() => {
                close();
                actions.onDuplicate(item);
              }}
            >
              Dupliquer
            </MenuButton>,
          );
          life.push(
            <MenuButton
              key="export"
              onClick={() => {
                close();
                actions.onExport(item);
              }}
            >
              Exporter le projet
            </MenuButton>,
          );
          groups.push(life);
          // 5F « Mettre en ligne » for the project's current chapter (the Studio picks it).
          groups.push([
            <MenuLink key="publish" href={`/projet/${slug}/publier`}>
              Publier un chapitre
            </MenuLink>,
          ]);
          if (item.canManage) {
            groups.push([
              archived ? (
                <MenuButton
                  key="restore"
                  onClick={() => {
                    close();
                    actions.onRestore(item);
                  }}
                >
                  Restaurer
                </MenuButton>
              ) : (
                <MenuButton
                  key="archive"
                  onClick={() => {
                    close();
                    actions.onArchive(item);
                  }}
                >
                  Archiver
                </MenuButton>
              ),
            ]);
          }
        }
        return (
          <>
            <div
              aria-hidden="true"
              style={{
                padding: '11px 14px',
                borderBottom: '1px solid var(--line)',
                fontFamily: 'var(--font-display)',
                fontSize: 11,
                letterSpacing: '.14em',
                textTransform: 'uppercase',
              }}
            >
              <Parts peers items={['⋯', item.title]} />
            </div>
            <div style={{ padding: '6px 0', fontSize: 13 }}>
              {groups.map((g, i) => (
                <div key={i} role="group" style={i > 0 ? { borderTop: '1px solid var(--line)', marginTop: 5 } : undefined}>
                  {g}
                </div>
              ))}
            </div>
          </>
        );
      }}
    </OverflowMenu>
  );
}

function ProjectRow({ item, archived, actions }: { item: MyProjectItem; archived: boolean; actions: RowActions }) {
  const router = useRouter();
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(item.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);

  const total = item.pageCount ?? 0;
  const done = item.validatedCount ?? 0;
  const held = item.heldByMe ?? 0;
  const pub = publication(item);
  const complete = total > 0 && done === total;
  const thumb = archived ? { width: 34, height: 46 } : { width: 40, height: 54 };

  async function save() {
    const title = draft.trim();
    if (!title || saving) return;
    if (title === item.title) return setRenaming(false);
    setSaving(true);
    setError(false);
    try {
      if (item.kind === 'collection') await updateCollection(item.id, { title });
      else await updateProjectInfo(item.slug ?? item.id, { title });
      actions.onRenamed(item.id, title);
      setRenaming(false);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  function startRename() {
    setDraft(item.title);
    setError(false);
    setRenaming(true);
  }

  // A click on the row's own space opens the project; controls inside (menu, buttons, links, inputs) keep their job.
  // Archived rows offer « Restaurer » instead, so they do not open.
  function openFromRow(e: React.MouseEvent<HTMLElement>) {
    if ((e.target as HTMLElement).closest('a, button, input, [role="menu"]')) return;
    if (window.getSelection()?.toString()) return; // a double-click or drag-select of the row's text is not an open
    router.push(openHref(item));
  }

  return (
    <li
      className={`ep-projets-row ep-row-hover${archived ? ' ep-projets-row--archived' : ' ep-row-hover--click'}`}
      onClick={archived ? undefined : openFromRow}
    >
      <div className="ep-projets-proj">
        <span aria-hidden="true" style={{ ...thumb, flex: '0 0 auto', border: '1px solid var(--line)', ...coverStyle(item.id, item.cover) }} />
        <span style={{ minWidth: 0, flex: 1 }}>
          {renaming ? (
            <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                className="ep-input"
                aria-label="Nouveau titre"
                value={draft}
                autoFocus
                maxLength={200}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void save();
                  if (e.key === 'Escape') setRenaming(false);
                }}
                style={{ flex: '1 1 160px', minWidth: 0, fontSize: 14, padding: '6px 9px' }}
              />
              <button type="button" className="ep-btn-compact ep-btn-compact--success" disabled={saving || !draft.trim()} onClick={() => void save()}>
                Enregistrer
              </button>
              <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={() => setRenaming(false)}>
                Annuler
              </button>
              {error && (
                <span role="alert" style={{ fontSize: 12, color: 'var(--red-text)', flexBasis: '100%' }}>
                  Le titre n&apos;a pas pu être enregistré.
                </span>
              )}
            </span>
          ) : (
            <b style={{ fontSize: archived ? 14 : 15, display: 'block', overflowWrap: 'anywhere' }}>
              {archived ? item.title : <Link href={openHref(item)} style={{ color: 'inherit', textDecoration: 'none' }}>{item.title}</Link>}
            </b>
          )}
          <span style={{ fontSize: 12, color: 'var(--muted2)' }}>{metaLine(item, archived)}</span>
          <Counters item={item} />
        </span>
      </div>

      <div className="ep-projets-todo">
        <span className="ep-projets-cell-label">À faire</span>
        {held > 0 ? (
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>{held} chez toi</span>
        ) : (
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>–</span>
        )}
      </div>

      <div className="ep-projets-prog">
        <span className="ep-projets-cell-label">Avancement</span>
        <span style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>
            {done} / {total}
          </span>
          <span aria-hidden="true" style={{ height: 3, background: 'var(--line)', display: 'block' }}>
            <span
              data-testid="progress-fill"
              style={{
                display: 'block',
                height: '100%',
                width: `${total ? (done / total) * 100 : 0}%`,
                background: archived ? 'var(--muted2)' : complete ? 'var(--ink)' : 'var(--red)',
              }}
            />
          </span>
        </span>
      </div>

      <div className="ep-projets-pub">
        <span className="ep-projets-cell-label">Publication</span>
        <span style={{ fontSize: 12, fontWeight: pub.strong ? 700 : 400, color: pub.strong ? 'var(--ink)' : 'var(--muted)' }}>{pub.label}</span>
      </div>

      <div className="ep-projets-act">
        {archived && item.canManage ? (
          <button
            type="button"
            className="ep-btn-compact ep-btn-compact--secondary"
            aria-label={`Restaurer ${item.title}`}
            onClick={() => actions.onRestore(item)}
            style={{ padding: '8px 14px' }}
          >
            Restaurer
          </button>
        ) : (
          <Link
            href={openHref(item)}
            aria-label={`Ouvrir ${item.title}`}
            className={`ep-btn-compact ${hasWork(item) && !archived ? 'ep-btn-compact--dark' : 'ep-btn-compact--secondary'}`}
            style={{ padding: '8px 14px', textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}
          >
            Ouvrir
          </Link>
        )}
        <RowMenu item={item} archived={archived} onRename={startRename} actions={actions} />
      </div>
    </li>
  );
}

function SkeletonRows() {
  return (
    <ul role="status" aria-label="Chargement de vos projets…" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {Array.from({ length: 3 }).map((_, i) => (
        <li key={i} aria-hidden="true" className="ep-projets-row ep-skeleton-delayed" style={{ minHeight: 83 }}>
          <div className="ep-projets-proj">
            <span style={{ width: 40, height: 54, background: 'var(--chip)', opacity: 0.5 }} />
            <span style={{ width: '40%', height: 14, background: 'var(--chip)', opacity: 0.5 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Drops `item` from a list response (archive / restore / delete moves it). */
const without = (b: MyProjectsResponse | null, id: string): MyProjectsResponse | null =>
  b && { ...b, items: b.items.filter((i) => i.id !== id), total: Math.max(0, (b.total ?? b.items.length) - 1) };
const withFirst = (b: MyProjectsResponse | null, item: MyProjectItem): MyProjectsResponse | null =>
  b && { ...b, items: [item, ...b.items], total: (b.total ?? b.items.length) + 1 };
const renamed = (b: MyProjectsResponse | null, id: string, title: string): MyProjectsResponse | null =>
  b && { ...b, items: b.items.map((i) => (i.id === id ? { ...i, title } : i)) };

export default function ProjetsClient() {
  const { account, loading: sessionLoading } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const [sort, setSort] = useState<ProjectSort>('activite');
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; href?: string } | null>(null);
  const [importing, setImporting] = useState(false);
  // CS-12 search + filters, read from and kept in the URL; the search applies 300 ms after the last key.
  const [qDraft, setQDraft] = useState(() => params.get('q') ?? '');
  const [q, setQ] = useState(() => (params.get('q') ?? '').trim());
  const [type, setType] = useState<ProjectTypeFilter>(() => pick(TYPES, params.get('type'), 'studio'));
  const [status, setStatus] = useState<ProjectStatusFilter>(() => pick(STATUSES, params.get('statut'), 'tous'));
  useEffect(() => {
    const t = setTimeout(() => setQ(qDraft.trim()), 300);
    return () => clearTimeout(t);
  }, [qDraft]);
  const synced = useRef(false);
  useEffect(() => {
    if (!synced.current) {
      synced.current = true; // the first render reads the URL; nothing to write back
      return;
    }
    const next = new URLSearchParams();
    if (q) next.set('q', q);
    if (type !== 'studio') next.set('type', type);
    if (status !== 'tous') next.set('statut', status);
    const qs = next.toString();
    router.replace(`/projets${qs ? `?${qs}` : ''}`, { scroll: false });
  }, [q, type, status, router]);
  // Leaving the page stops waiting for a duplicate / an export (the job itself carries on).
  const jobs = useRef<AbortController | null>(null);
  useEffect(() => {
    jobs.current = new AbortController();
    return () => jobs.current?.abort();
  }, []);

  const base: MyProjectsQuery = { scope: 'all', type, status, sort, ...(q ? { q } : {}) };
  // DR-14: the shared hook owns each load; local moves (archive / restore / rename) layer on top.
  const activeFeed = useFetchState(
    () => (account ? getMyProjects({ ...base, page: 1 }) : Promise.resolve(null)),
    [account, sort, q, type, status],
  );
  const archivedFeed = useFetchState(
    () => (account ? getMyProjects({ ...base, archived: true, page: 1 }) : Promise.resolve(null)),
    [account, sort, q, type, status],
  );
  // CS-16: the soft-deleted projects this person leads, listed until their purge date (no restore, owner 2026-12-15).
  const deletedFeed = useFetchState(
    () => (account ? getMyProjects({ ...base, deleted: true, page: 1 }) : Promise.resolve(null)),
    [account, sort, q, type, status],
  );
  const [deletedList, setDeleted] = useOverride<MyProjectsResponse | null>(deletedFeed.data);
  const [active, setActive] = useOverride<MyProjectsResponse | null>(activeFeed.data);
  const [archivedList, setArchived] = useOverride<MyProjectsResponse | null>(archivedFeed.data);

  async function loadMore(list: 'active' | 'archived' | 'deleted') {
    const cur = { active, archived: archivedList, deleted: deletedList }[list];
    const res = await getMyProjects({
      ...base,
      archived: list === 'archived' || undefined,
      deleted: list === 'deleted' || undefined,
      page: (cur?.page ?? 1) + 1,
    });
    ({ active: setActive, archived: setArchived, deleted: setDeleted })[list]((prev) => (prev ? { ...res, items: [...prev.items, ...res.items] } : res));
  }

  const actions: RowActions = {
    onArchive: (item) => {
      setActionError(null);
      archiveProject(item.slug ?? item.id).then(
        (r) => {
          setActive((b) => without(b, item.id));
          setArchived((b) => withFirst(b, { ...item, archivedAt: r.archivedAt }));
        },
        () => setActionError(ACTION_FAILED),
      );
    },
    onRestore: (item) => {
      setActionError(null);
      restoreProject(item.slug ?? item.id).then(
        () => {
          setArchived((b) => without(b, item.id));
          setActive((b) => withFirst(b, { ...item, archivedAt: null }));
        },
        () => setActionError(ACTION_FAILED),
      );
    },
    onRenamed: (id, title) => {
      setActive((b) => renamed(b, id, title));
      setArchived((b) => renamed(b, id, title));
    },
    onDeleteCollection: (item) => {
      setActionError(null);
      deleteCollection(item.id).then(
        () => setActive((b) => without(b, item.id)),
        () => setActionError(ACTION_FAILED),
      );
    },
    onDuplicate: (item) => {
      setActionError(null);
      setNotice({ text: `Copie de « ${item.title} » en cours…` });
      runProjectJob(() => duplicateProject(item.slug ?? item.id), jobs.current?.signal).then(
        (job) => {
          // The copy holds the asker's own files only: a shared scenario stays behind, and the job says so.
          setNotice({ text: job.note ? `La copie est prête. ${job.note}` : 'La copie est prête.', href: job.projectSlug ? `/projet/${job.projectSlug}` : undefined });
          activeFeed.retry();
        },
        (e: unknown) => {
          if (e instanceof DOMException) return;
          setNotice(null);
          setActionError(apiErrorMessage(e, ACTION_FAILED));
        },
      );
    },
    onExport: (item) => {
      setActionError(null);
      setNotice({ text: `Préparation de l’export de « ${item.title} »…` });
      runProjectJob(() => createProjectExport(item.slug ?? item.id, { format: 'project-archive' }), jobs.current?.signal).then(
        (job) => {
          setNotice(null);
          if (job.url) downloadFile(job.url);
        },
        (e: unknown) => {
          if (e instanceof DOMException) return;
          setNotice(null);
          setActionError(apiErrorMessage(e, ACTION_FAILED));
        },
      );
    },
  };

  if (sessionLoading) return <div aria-busy="true" style={{ minHeight: 300 }} />;

  if (!account) {
    return (
      <div style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ fontSize: 32, marginBottom: 10 }}>
          Mes projets
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15, marginBottom: 20 }}>Connectez-vous pour retrouver vos projets et vos collections.</p>
        <Link href="/connexion?redirect=/projets" className="ep-btn-primary" style={{ display: 'inline-block', textDecoration: 'none' }}>
          Se connecter
        </Link>
      </div>
    );
  }

  const items = active?.items ?? [];
  const archivedItems = archivedList?.items ?? [];
  const archivedTotal = archivedList?.total ?? archivedItems.length;
  const deletedItems = deletedList?.items ?? [];
  const deletedTotal = deletedList?.total ?? deletedItems.length;

  return (
    <div className="ep-projets">
      <div className="ep-projets-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div className="ep-eyebrow">
            <Parts lead items={['Studio', 'mes projets']} />
          </div>
          <h1 id="ep-projets-title" className="ep-page-title">
            Ce que tu produis
          </h1>
        </div>
        <div style={{ flex: 1 }} />
        <div className="ep-projets-tools">
          <input
            type="search"
            className="ep-input ep-projets-search"
            aria-label="Rechercher un projet"
            placeholder="Rechercher un projet"
            value={qDraft}
            onChange={(e) => setQDraft(e.target.value)}
            autoComplete="off"
          />
          <OnBrandSelect
            aria-label="Filtrer par type"
            value={type}
            onChange={(e) => setType(e.target.value as ProjectTypeFilter)}
            className="ep-projets-tool"
            style={{ width: 'auto', padding: '9px 14px' }}
          >
            {TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </OnBrandSelect>
          <OnBrandSelect
            aria-label="Filtrer par statut"
            value={status}
            onChange={(e) => setStatus(e.target.value as ProjectStatusFilter)}
            className="ep-projets-tool"
            style={{ width: 'auto', padding: '9px 14px' }}
          >
            {STATUSES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </OnBrandSelect>
          <button type="button" className="ep-btn-secondary ep-projets-tool" onClick={() => setImporting(true)}>
            Importer
          </button>
          <OnBrandSelect
            aria-label="Trier les projets"
            value={sort}
            onChange={(e) => setSort(e.target.value as ProjectSort)}
            className="ep-projets-tool"
            style={{ width: 'auto', padding: '9px 14px' }}
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </OnBrandSelect>
        </div>
      </div>

      <div className="ep-projets-body">
        {actionError && (
          <p role="alert" style={{ color: 'var(--red-text)', fontSize: 13, fontWeight: 700, margin: '0 0 10px' }}>
            {actionError}
          </p>
        )}
        {notice && (
          <p role="status" style={{ fontSize: 13, fontWeight: 700, margin: '0 0 10px', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            {notice.text}
            {notice.href && (
              <Link href={notice.href} className="ep-btn-compact ep-btn-compact--dark" style={{ textDecoration: 'none' }}>
                Ouvrir la copie
              </Link>
            )}
          </p>
        )}
        <section aria-labelledby="ep-projets-title" className="ep-projets-table">
          <div className="ep-projets-row ep-projets-colhead" aria-hidden="true">
            <span>Projet</span>
            <span>À faire</span>
            <span>Avancement</span>
            <span>Publication</span>
            <span style={{ textAlign: 'right' }}>Action</span>
          </div>

          {activeFeed.state === 'loading' && <SkeletonRows />}

          {activeFeed.state === 'error' && (
            <div role="alert" style={{ padding: '18px 20px', borderBottom: '1px solid var(--line)' }}>
              <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 10px' }}>Impossible de charger vos projets.</p>
              <button type="button" className="ep-btn-primary" onClick={activeFeed.retry}>
                Réessayer
              </button>
            </div>
          )}

          {activeFeed.state === 'ready' && (
            <>
              {items.length === 0 && (
                <p style={{ margin: 0, padding: '18px 20px', fontSize: 13, fontWeight: 700, color: 'var(--muted)', borderBottom: '1px solid var(--line)' }}>
                  {q || type !== 'studio' || status !== 'tous' ? 'Aucun résultat' : 'Aucun projet, créez-en un'}
                </p>
              )}
              <ul aria-label="Projets actifs" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {items.map((item) => (
                  <ProjectRow key={`${item.kind}-${item.id}`} item={item} archived={false} actions={actions} />
                ))}
              </ul>
              {items.length < (active?.total ?? 0) && (
                <div style={{ padding: '10px 20px', borderBottom: '1px solid var(--line)', textAlign: 'center' }}>
                  <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={() => void loadMore('active')}>
                    Charger plus
                  </button>
                </div>
              )}
            </>
          )}

          <Link href="/creer" className="ep-projets-new">
            ＋ Nouveau projet
          </Link>

          {archivedTotal > 0 && (
            <>
              <div className="ep-projets-band">
                <Parts items={['Archivés', archivedTotal]} />
                <div style={{ flex: 1 }} />
                <span className="ep-projets-band-note">Hors ligne, modifiables</span>
              </div>
              <ul aria-label="Projets archivés" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {archivedItems.map((item) => (
                  <ProjectRow key={`archived-${item.id}`} item={item} archived actions={actions} />
                ))}
              </ul>
              {archivedItems.length < archivedTotal && (
                <div style={{ padding: '10px 20px', textAlign: 'center' }}>
                  <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={() => void loadMore('archived')}>
                    Charger plus
                  </button>
                </div>
              )}
            </>
          )}

          {deletedItems.length > 0 && (
            <>
              <div className="ep-projets-band">
                <Parts items={['Supprimés', deletedTotal]} />
                <div style={{ flex: 1 }} />
                <span className="ep-projets-band-note">Supprimés définitivement à la purge</span>
              </div>
              <ul aria-label="Projets supprimés" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {deletedItems.map((item) => {
                  // CS-16: no restore (owner, 2026-12-15); past the grace window the purge is pending.
                  const purging = !!item.purgeAt && new Date(item.purgeAt).getTime() <= Date.now();
                  return (
                  <li key={`deleted-${item.id}`} style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '12px 20px', borderBottom: '1px solid var(--line)' }}>
                    <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                      <b style={{ display: 'block', fontSize: 14, overflowWrap: 'anywhere' }}>{item.title}</b>
                      <span style={{ fontSize: 12, color: 'var(--muted2)' }}>
                        {`Supprimé le ${dayLabel(item.deletedAt)}, purge le ${dayLabel(item.purgeAt)}`}
                      </span>
                    </div>
                    {purging && <span style={{ fontSize: 12, color: 'var(--muted2)' }}>En cours de purge</span>}
                  </li>
                  );
                })}
              </ul>
              {deletedItems.length < deletedTotal && (
                <div style={{ padding: '10px 20px', textAlign: 'center' }}>
                  <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={() => void loadMore('deleted')}>
                    Charger plus
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </div>
      {importing && <ImportProjectDialog onClose={() => setImporting(false)} onImported={(slug) => router.push(`/projet/${slug}`)} />}
    </div>
  );
}

const ACTION_FAILED = 'L’action n’a pas pu aboutir. Réessaie dans un instant.';

const dayLabel = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' }) : '');
