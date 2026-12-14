'use client';

// Studio 3A « Étape 0 · Projets » (route /projets) — replica of `Studio - Directions.dc.html` #3a:
// eyebrow « Studio · mes projets », title « Ce que tu produis », Importer + « Trier : activité ▾ », then
// one table (Projet · À faire · Avancement · Publication · Action) of the active projects and collections,
// the « ＋ Nouveau projet » row, and the « Archivés · N » list. Every row keeps ONE visible action
// (Ouvrir / Restaurer); everything else goes through the row's « ⋯ » menu.
// Deviations (recorded in the redesign report): Importer is drawn but disabled (no import backend);
// Dupliquer / Exporter le projet / Retirer de la vitrine are left out of the menu (no endpoint) and a
// project has no Supprimer (CS-16 not built) — a collection's Supprimer uses its existing DELETE.
// Standalone illustrations are not listed (`type: 'studio'`): the redesign's table holds projects and
// collections only; an illustration stays reachable from the profile portfolio / gallery.
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { MyProjectItem, MyProjectsResponse, ProjectSort } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import {
  archiveProject,
  deleteCollection,
  getMyProjects,
  restoreProject,
  restoreDeletedProject,
  updateCollection,
  updateProjectInfo,
} from '../../lib/api';
import { useFetchState, useOverride } from '../../lib/useFetchState';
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
  onRestoreDeleted: (item: MyProjectItem) => void;
  onRenamed: (id: string, title: string) => void;
  onDeleteCollection: (item: MyProjectItem) => void;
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
            <MenuLink key="tome" href={`/projet/${slug}/arrangement`} label={`Tout le tome, ${plural(item.pageCount ?? 0, 'planche')}`}>
              Tout le tome<span className="ep-projets-menu-count">{plural(item.pageCount ?? 0, 'planche')}</span>
            </MenuLink>,
            <MenuLink key="members" href={`/projet/${slug}?tab=groupe`} label={`Membres & rôles, ${plural(item.memberCount ?? 1, 'membre')}`}>
              Membres &amp; rôles<span className="ep-projets-menu-count">{item.memberCount ?? 1}</span>
            </MenuLink>,
          ]);
          if (item.canWrite) groups.push([renameItem]);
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

  return (
    <li className={`ep-projets-row${archived ? ' ep-projets-row--archived' : ''}`}>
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
            <b style={{ fontSize: archived ? 14 : 15, display: 'block', overflowWrap: 'anywhere' }}>{item.title}</b>
          )}
          <span style={{ fontSize: 12, color: 'var(--muted2)' }}>{metaLine(item, archived)}</span>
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
  const [sort, setSort] = useState<ProjectSort>('activite');
  const [actionError, setActionError] = useState(false);

  // DR-14: the shared hook owns each load; local moves (archive / restore / rename) layer on top.
  const activeFeed = useFetchState(
    () => (account ? getMyProjects({ scope: 'all', type: 'studio', sort, page: 1 }) : Promise.resolve(null)),
    [account, sort],
  );
  const archivedFeed = useFetchState(
    () => (account ? getMyProjects({ scope: 'all', type: 'studio', archived: true, sort, page: 1 }) : Promise.resolve(null)),
    [account, sort],
  );
  // CS-16: the soft-deleted projects this person leads, restorable until their purge date.
  const deletedFeed = useFetchState(
    () => (account ? getMyProjects({ scope: 'all', type: 'studio', deleted: true, sort, page: 1 }) : Promise.resolve(null)),
    [account, sort],
  );
  const [deletedList, setDeleted] = useOverride<MyProjectsResponse | null>(deletedFeed.data);
  const [active, setActive] = useOverride<MyProjectsResponse | null>(activeFeed.data);
  const [archivedList, setArchived] = useOverride<MyProjectsResponse | null>(archivedFeed.data);

  async function loadMore(list: 'active' | 'archived' | 'deleted') {
    const cur = { active, archived: archivedList, deleted: deletedList }[list];
    const res = await getMyProjects({
      scope: 'all',
      type: 'studio',
      sort,
      archived: list === 'archived' || undefined,
      deleted: list === 'deleted' || undefined,
      page: (cur?.page ?? 1) + 1,
    });
    ({ active: setActive, archived: setArchived, deleted: setDeleted })[list]((prev) => (prev ? { ...res, items: [...prev.items, ...res.items] } : res));
  }

  const actions: RowActions = {
    onArchive: (item) => {
      setActionError(false);
      archiveProject(item.slug ?? item.id).then(
        (r) => {
          setActive((b) => without(b, item.id));
          setArchived((b) => withFirst(b, { ...item, archivedAt: r.archivedAt }));
        },
        () => setActionError(true),
      );
    },
    onRestore: (item) => {
      setActionError(false);
      restoreProject(item.slug ?? item.id).then(
        () => {
          setArchived((b) => without(b, item.id));
          setActive((b) => withFirst(b, { ...item, archivedAt: null }));
        },
        () => setActionError(true),
      );
    },
    onRestoreDeleted: (item) => {
      setActionError(false);
      restoreDeletedProject(item.slug ?? item.id).then(
        () => {
          setDeleted((b) => without(b, item.id));
          // A project archived before it was deleted comes back archived, not active.
          const restored = { ...item, deletedAt: null, purgeAt: null };
          (item.archivedAt ? setArchived : setActive)((b) => withFirst(b, restored));
        },
        () => setActionError(true),
      );
    },
    onRenamed: (id, title) => {
      setActive((b) => renamed(b, id, title));
      setArchived((b) => renamed(b, id, title));
    },
    onDeleteCollection: (item) => {
      setActionError(false);
      deleteCollection(item.id).then(
        () => setActive((b) => without(b, item.id)),
        () => setActionError(true),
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
          <button type="button" className="ep-btn-secondary ep-projets-tool" disabled title="L'import de projet arrive bientôt">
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
            L&apos;action n&apos;a pas pu aboutir. Réessaie dans un instant.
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
                  Aucun projet, créez-en un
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
                <span className="ep-projets-band-note">Restaurables avant la purge</span>
              </div>
              <ul aria-label="Projets supprimés" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {deletedItems.map((item) => {
                  // Past the grace window the purge is pending: nothing to restore any more (it would 410).
                  const purging = !!item.purgeAt && new Date(item.purgeAt).getTime() <= Date.now();
                  return (
                  <li key={`deleted-${item.id}`} style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '12px 20px', borderBottom: '1px solid var(--line)' }}>
                    <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                      <b style={{ display: 'block', fontSize: 14, overflowWrap: 'anywhere' }}>{item.title}</b>
                      <span style={{ fontSize: 12, color: 'var(--muted2)' }}>
                        {`Supprimé le ${dayLabel(item.deletedAt)}, purge le ${dayLabel(item.purgeAt)}`}
                      </span>
                    </div>
                    {purging ? (
                      <span style={{ fontSize: 12, color: 'var(--muted2)' }}>En cours de purge</span>
                    ) : (
                      <button
                        type="button"
                        className="ep-btn-compact ep-btn-compact--secondary"
                        aria-label={`Restaurer ${item.title}`}
                        onClick={() => actions.onRestoreDeleted(item)}
                        style={{ padding: '8px 14px', minHeight: 44 }}
                      >
                        Restaurer
                      </button>
                    )}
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
    </div>
  );
}

const dayLabel = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' }) : '');
