'use client';

// P22 — Espace éditeur, replica of the redesign (Plateforme - Ecrans, p22): « Repérer, suivre,
// contacter » head, four count tiles, the « À repérer » list (Filtrer ▾ menu, Lire / Contacter per
// row) and a rail with the vitrine (dark --bar card) and the recent contacts.
//
// PE-1 (the editor's own API: comptes de repérage, followed series, per-house vitrine) is not built,
// so every block reads the closest REAL data and nothing is invented:
//   séries suivies   = the viewer's « Ma liste » (GET /me/list)
//   nouveaux chap.   = chapters published past the viewer's reading point in those series
//   à repérer        = GET /catalog (populaires, series formats, Filtrer facets) minus « Ma liste »;
//                      credits + public come from GET /works/:slug for the 3 rows shown
//   signal           = the week's trending growth (GET /catalog/trending), only for works it ranks
//   vitrine          = the editor's own three slots in the catalogue's « Sélection éditeur » rail
//                      (GET /editeur/vitrine), edited from « Modifier la vitrine » (VitrineModal, PUT)
//   contacts         = the viewer's open conversations (messaging context, already loaded)
import { Fragment, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  isWork18Plus,
  type CatalogFormat,
  type CatalogStatut,
  type EditorVitrineSlot,
  type WorkCreatorDto,
  type WorkDetail,
} from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useAgeCleared } from '../../lib/ageGate';
import { EMPTY_FILTERS, filtersToQuery } from '../../lib/catalog';
import { coverStyle } from '../../lib/cover';
import { creditLabel } from '../../lib/credits';
import { useMessaging } from '../../lib/messaging';
import { useSession } from '../../lib/session';
import { useFetchState } from '../../lib/useFetchState';
import Cover18Overlay from '../age/Cover18Overlay';
import PostCallModal from '../appels/PostCallModal';
import { CaretDownIcon, CheckIcon } from '../icons';
import Parts from '../Parts';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import EditorContactModal from './EditorContactModal';
import VitrineModal from './VitrineModal';
import './espace-editeur.css';

// Illustration collections are not « séries »: the catalogue's other formats only.
const SERIES_FORMATS: CatalogFormat[] = ['Manga', 'One-shot', 'Roman'];
const GENRE_OPTIONS = [
  { id: 'seinen', label: 'Seinen' },
  { id: 'josei', label: 'Josei' },
  { id: 'shonen', label: 'Shônen' },
];
const STATUT_OPTIONS: { id: CatalogStatut; label: string }[] = [
  { id: 'en-cours', label: 'Série en cours' },
  { id: 'complete', label: 'Terminée' },
];
const ROWS = 3;
const ORDINALS = ['1ᵉʳ', '2ᵉ', '3ᵉ'];
const DAY = 86_400_000;

const s = (n: number) => (n > 1 ? 's' : '');

// ponytail: one GET /works/:slug per visible row / vitrine slot (≤ 6, in parallel) — a credits field
// on the catalogue card would remove them. allSettled: an age-restricted 403 must not blank the rest.
async function fetchWorks(slugs: string[]): Promise<Map<string, WorkDetail>> {
  const settled = await Promise.allSettled(slugs.map((slug) => api.getWork(slug)));
  return new Map(settled.flatMap((r) => (r.status === 'fulfilled' ? [[r.value.slug, r.value] as const] : [])));
}

/** « Sofiane Ait dessin, Nadia Berrada scénario » — one entry per person (name, then their roles). */
function creditsLine(team: WorkCreatorDto[]): ReactNode {
  const people = new Map<string, { name: string; roles: string[] }>();
  for (const m of team) {
    const p = people.get(m.id) ?? { name: m.name, roles: [] };
    p.roles.push(creditLabel(m.role));
    people.set(m.id, p);
  }
  return [...people.values()].map((p, i) => (
    <Fragment key={i}>
      {i > 0 && ', '}
      <Parts items={[p.name, p.roles.join(' et ')]} />
    </Fragment>
  ));
}

const tileLabel = {
  fontSize: 10,
  letterSpacing: '.14em',
  textTransform: 'uppercase',
  color: 'var(--muted2)',
  fontWeight: 700,
} as const;

function Kpi({ label, value, sub }: { label: string; value: number | null; sub?: string }) {
  return (
    <div className="ep-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={tileLabel}>{label}</span>
      <b style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 30, lineHeight: 1 }}>{value ?? ' '}</b>
      <span style={{ fontSize: 11, color: 'var(--muted2)' }}>{sub || ' '}</span>
    </div>
  );
}

const menuHeading = { ...tileLabel, padding: '8px 13px 4px' } as const;

function CheckItem({ checked, onClick, children }: { checked: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      className="ep-menu-item ed-tap"
      onClick={onClick}
      style={{
        width: '100%',
        padding: '8px 13px',
        fontSize: 13,
        display: 'flex',
        alignItems: 'center',
        gap: 9,
        border: 'none',
        cursor: 'pointer',
        fontFamily: 'inherit',
        textAlign: 'left',
      }}
    >
      {children}
      {checked && (
        <span aria-hidden="true" style={{ marginLeft: 'auto', display: 'inline-flex' }}>
          <CheckIcon size={13} />
        </span>
      )}
    </button>
  );
}

/** A trigger + anchored panel (the shared popover: fixed, top layer, re-placed on scroll/resize). */
function Popover({
  width,
  label,
  trigger,
  triggerClass,
  triggerStyle,
  children,
}: {
  width: number;
  label: string;
  trigger: ReactNode;
  triggerClass: string;
  triggerStyle: React.CSSProperties;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    open,
    (restoreFocus) => {
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    { width },
  );
  return (
    <div ref={rootRef} style={{ display: 'flex' }}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={triggerClass}
        style={triggerStyle}
      >
        {trigger}
      </button>
      {open && (
        <div ref={panelRef} role="menu" aria-label={label} style={anchoredPanelStyle(pos, width)}>
          {children}
        </div>
      )}
    </div>
  );
}

export default function EspaceEditeurClient() {
  const { account } = useSession();
  const cleared = useAgeCleared(account);
  const { conversations } = useMessaging();
  const [genres, setGenres] = useState<string[]>([]);
  const [statut, setStatut] = useState<CatalogStatut | undefined>();
  const [contact, setContact] = useState<{ title: string; members: WorkCreatorDto[] } | null>(null);
  const [posting, setPosting] = useState(false);

  const query = filtersToQuery({ ...EMPTY_FILTERS, genre: genres, statut, format: SERIES_FORMATS });
  const catalog = useFetchState(() => api.getCatalog(query), [query.toString()]);
  const list = useFetchState(() => (account ? api.getMyList() : Promise.resolve([])), [account?.id]);
  const mine = useFetchState(api.getMyVitrine, []);
  const [savedVitrine, setSavedVitrine] = useState<EditorVitrineSlot[] | null>(null);
  const [editingVitrine, setEditingVitrine] = useState(false);
  const trending = useFetchState(api.getCatalogTrending, []);

  const followed = (list.data ?? []).filter((w) => w.format !== 'Illustration(s)');
  const followedSlugs = new Set(followed.map((w) => w.slug));
  const candidates = (catalog.data?.items ?? []).filter((w) => !followedSlugs.has(w.slug)).slice(0, ROWS);
  const vitrine = savedVitrine ?? mine.data?.slots ?? [];
  const detailSlugs = [...candidates.map((w) => w.slug), ...vitrine.map((p) => p.slug)];
  const details = useFetchState(() => fetchWorks(detailSlugs), [detailSlugs.join(',')]);
  const work = (slug: string) => details.data?.get(slug);
  const growth = new Map((trending.data ?? []).map((t) => [t.id, t.growthPct]));

  const newChapters = list.data
    ? followed.reduce((n, w) => n + (w.lastChapterNumber == null ? 0 : Math.max(0, w.totalChapters - w.lastChapterNumber)), 0)
    : null;
  const threads = conversations.filter((c) => c.type !== 'salon' && c.status === 'open' && c.lastMessage);
  // ponytail: « sans réponse » = my message is the thread's last one, matched on the sender NAME the
  // preview carries (it has no sender id) — a namesake in the same thread would read as a reply.
  const awaiting = (c: (typeof threads)[number]) => c.lastMessage?.senderName === account?.displayName;
  const noReply = threads.filter(awaiting).length;

  function toggleGenre(id: string) {
    setGenres((g) => (g.includes(id) ? g.filter((x) => x !== id) : [...g, id]));
  }

  function exportVeille() {
    const link = (slug: string) => `${window.location.origin}/oeuvre/${slug}`;
    const rows = [
      ['Titre', 'Statut', 'Lien'],
      ...followed.map((w) => [w.title, 'suivie', link(w.slug)]),
      ...candidates.map((w) => [w.title, 'à repérer', link(w.slug)]),
    ];
    const csv = rows.map((r) => r.map((v) => `"${v.replace(/"/g, '""')}"`).join(';')).join('\n');
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'veille-encre-et-plume.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  return (
    <div className="ed-root" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <div className="ed-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '.09em', textTransform: 'uppercase', color: 'var(--red-text)' }}>
            Espace édition
          </div>
          <h1 className="ed-title">Repérer, suivre, contacter</h1>
          {account && (
            <p style={{ fontSize: 15, color: 'var(--muted)', fontWeight: 500, margin: 0 }}>
              <Parts lead items={[account.displayName, `${followed.length} série${s(followed.length)} suivie${s(followed.length)}`]} />
            </p>
          )}
        </div>
        <div className="ed-spacer" />
        <div className="ed-head-actions">
          {/* PE-2 / PE-3 / PE-4 entry points: the redesign draws none, so secondary actions in the head (deviation, see report). */}
          <Link href="/espace-editeur/talents" className="ep-btn-secondary ed-tap" style={{ fontSize: 12, padding: '9px 13px', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center' }}>
            Radar de talents
          </Link>
          <Link href="/espace-editeur/shortlist" className="ep-btn-secondary ed-tap" style={{ fontSize: 12, padding: '9px 13px', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center' }}>
            Shortlist
          </Link>
          <Link href="/espace-editeur/tendances" className="ep-btn-secondary ed-tap" style={{ fontSize: 12, padding: '9px 13px', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center' }}>
            Tendances
          </Link>
          <Link href="/espace-editeur/concours" className="ep-btn-secondary ed-tap" style={{ fontSize: 12, padding: '9px 13px', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center' }}>
            Concours
          </Link>
          <Link href="/espace-editeur/actualites" className="ep-btn-secondary ed-tap" style={{ fontSize: 12, padding: '9px 13px', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center' }}>
            Actualités
          </Link>
          <Link href="/espace-editeur/contrats" className="ep-btn-secondary ed-tap" style={{ fontSize: 12, padding: '9px 13px', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center' }}>
            Contrats
          </Link>
          <button type="button" onClick={exportVeille} className="ep-btn-secondary ed-tap" style={{ fontSize: 12, padding: '9px 13px', whiteSpace: 'nowrap' }}>
            Exporter la veille
          </button>
          <button type="button" onClick={() => setPosting(true)} className="ep-btn-primary ed-tap" style={{ fontSize: 12, padding: '10px 15px', whiteSpace: 'nowrap' }}>
            ＋ Publier un appel
          </button>
        </div>
      </div>

      <div className="ed-body">
        <div className="ed-main">
          <div className="ed-kpis">
            <Kpi label="Séries suivies" value={list.data ? followed.length : null} />
            <Kpi label="Nouveaux chapitres" value={newChapters} sub="depuis votre lecture" />
            <Kpi label="Sélection éditeur" value={mine.data ? vitrine.length : null} sub="en vitrine" />
            <Kpi label="Contacts ouverts" value={account ? threads.length : null} sub={account ? `${noReply} sans réponse` : undefined} />
          </div>

          <section className="ep-card" aria-labelledby="ed-scout-title" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '13px 16px', borderBottom: '2px solid var(--ink)', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <h2 id="ed-scout-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 15, textTransform: 'uppercase', margin: 0 }}>
                À repérer
              </h2>
              <span style={{ fontSize: 11, color: 'var(--muted2)' }}>séries qui montent et qui ne sont pas encore suivies</span>
              <div style={{ flex: 1 }} />
              <Popover
                width={250}
                label="Filtrer les séries"
                triggerClass="ep-btn-compact ep-btn-compact--secondary ed-tap"
                triggerStyle={{ fontSize: 11, padding: '6px 10px', minHeight: 0, display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}
                trigger={
                  <>
                    Filtrer
                    <CaretDownIcon size={10} />
                  </>
                }
              >
                <div style={menuHeading}>Genre</div>
                {GENRE_OPTIONS.map((o) => (
                  <CheckItem key={o.id} checked={genres.includes(o.id)} onClick={() => toggleGenre(o.id)}>
                    {o.label}
                  </CheckItem>
                ))}
                <div style={menuHeading}>Avancement</div>
                {STATUT_OPTIONS.map((o) => (
                  <CheckItem key={o.id} checked={statut === o.id} onClick={() => setStatut((v) => (v === o.id ? undefined : o.id))}>
                    {o.label}
                  </CheckItem>
                ))}
              </Popover>
            </div>

            {catalog.state !== 'ready' ? (
              <p style={{ margin: 0, padding: '14px 16px', fontSize: 12, color: catalog.state === 'error' ? 'var(--red-text)' : 'var(--muted2)', borderBottom: '1px solid var(--line)' }}>
                {catalog.state === 'error' ? 'Impossible de charger les séries.' : 'Chargement…'}
              </p>
            ) : candidates.length === 0 ? (
              <p style={{ margin: 0, padding: '14px 16px', fontSize: 12, color: 'var(--muted2)', borderBottom: '1px solid var(--line)' }}>
                Aucune série à repérer pour ces filtres.
              </p>
            ) : (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {candidates.map((w) => {
                  const d = work(w.slug);
                  const members = d ? [...new Map(d.team.filter((m) => m.id !== account?.id).map((m) => [m.id, m])).values()] : [];
                  const g = growth.get(w.id);
                  return (
                    <li key={w.id} className="ed-row">
                      <span style={{ position: 'relative', width: 44, height: 58, flex: '0 0 auto' }}>
                        <span aria-hidden="true" style={{ position: 'absolute', inset: 0, border: '1px solid var(--line)', borderRadius: 4, ...coverStyle(w.id, w.cover) }} />
                        <Cover18Overlay is18plus={w.is18plus} cleared={cleared} label="Œuvre 18+" />
                      </span>
                      <span className="ed-row-text" style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
                        <Link href={`/oeuvre/${w.slug}`} style={{ color: 'inherit', textDecoration: 'none' }}>
                          <b style={{ fontSize: 14 }}>{w.title}</b>
                        </Link>
                        {d && d.team.length > 0 && <span style={{ fontSize: 12, color: 'var(--muted2)' }}>{creditsLine(d.team)}</span>}
                        <span style={{ fontSize: 11, color: 'var(--muted2)' }}>
                          <Parts
                            peers
                            items={[w.genre, <><b>{w.chapterCount}</b> chapitre{s(w.chapterCount)}</>, d ? d.audienceRating : w.is18plus && '18+']}
                          />
                        </span>
                      </span>
                      <span className="ed-signal" style={{ fontSize: 11, fontWeight: 700, color: 'var(--red-text)', flex: '0 0 auto', width: 110, textAlign: 'right' }}>
                        {g === undefined ? '' : g > 0 ? `＋${g} %` : g < 0 ? `${g} %` : 'stable'}
                      </span>
                      <span className="ed-row-actions" style={{ display: 'flex', gap: 6, flex: '0 0 auto' }}>
                        <Link
                          href={`/oeuvre/${w.slug}`}
                          aria-label={`Lire, ${w.title}`}
                          className="ep-btn-compact ep-btn-compact--secondary ed-tap"
                          style={{ fontSize: 11, padding: '7px 11px', minHeight: 0, textDecoration: 'none', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center' }}
                        >
                          Lire
                        </Link>
                        <button
                          type="button"
                          aria-label={`Contacter, ${w.title}`}
                          disabled={members.length === 0}
                          onClick={() => setContact({ title: w.title, members })}
                          className="ep-btn-compact ep-btn-compact--dark ed-tap"
                          style={{ fontSize: 11, padding: '7px 11px', minHeight: 0, whiteSpace: 'nowrap' }}
                        >
                          Contacter
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {catalog.data && (
              <Link
                href={`/decouvrir${query.toString() ? `?${query}` : ''}`}
                className="ed-tap"
                style={{ display: 'block', padding: '12px 16px', fontSize: 12, fontWeight: 700, color: 'var(--muted2)', textAlign: 'center', textDecoration: 'none' }}
              >
                Voir les {catalog.data.total} séries repérées
              </Link>
            )}
          </section>
        </div>

        <aside className="ed-aside">
          <div style={{ background: 'var(--bar)', color: 'var(--bar-text)', borderRadius: 4, padding: 17, display: 'flex', flexDirection: 'column', gap: 11 }}>
            <div style={{ fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--red-text)', fontWeight: 700 }}>Votre vitrine</div>
            <p style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--bar-dim)', margin: 0 }}>
              Trois séries mises en avant dans le catalogue, sous l&apos;étiquette « Sélection éditeur ».
            </p>
            <div style={{ display: 'flex', gap: 7 }}>
              {[0, 1, 2].map((i) => {
                const p = vitrine[i];
                const d = p ? work(p.slug) : undefined;
                const tile = { position: 'relative', width: 44, height: 58, borderRadius: 4, border: '1px solid var(--line)', overflow: 'hidden', ...coverStyle(p?.workId ?? String(i), p?.cover ?? null) } as const;
                return p ? (
                  <Link key={p.workId} href={`/oeuvre/${p.slug}`} aria-label={p.title} style={tile}>
                    <Cover18Overlay is18plus={d ? isWork18Plus(d.audienceRating) : false} cleared={cleared} label="Œuvre 18+" />
                  </Link>
                ) : (
                  <span key={i} aria-hidden="true" style={tile} />
                );
              })}
            </div>
            <Popover
              width={262}
              label="Vitrine"
              triggerClass="ep-btn-primary ed-tap"
              triggerStyle={{ flex: 1, fontSize: 12, padding: 9, textAlign: 'center' }}
              trigger="Modifier la vitrine"
            >
              <div style={menuHeading}>Trois emplacements</div>
              {vitrine.length === 0 && <div style={{ padding: '8px 13px', fontSize: 13, color: 'var(--muted2)' }}>Aucune série en vitrine.</div>}
              {vitrine.map((p, i) => (
                <Link
                  key={p.workId}
                  href={`/oeuvre/${p.slug}`}
                  role="menuitem"
                  className="ep-menu-item ed-tap"
                  style={{ padding: '8px 13px', fontSize: 13, display: 'flex', alignItems: 'center', gap: 9, textDecoration: 'none' }}
                >
                  {p.title}
                  <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)' }}>{ORDINALS[i]}</span>
                </Link>
              ))}
              <div aria-hidden="true" style={{ height: 1, background: 'var(--line)', margin: '5px 0' }} />
              <button type="button" role="menuitem" className="ep-menu-item ed-tap" onClick={() => setEditingVitrine(true)} style={{ padding: '8px 13px', fontSize: 13, display: 'flex', alignItems: 'center', gap: 9, width: '100%', textAlign: 'left' }}>
                Remplacer un emplacement
              </button>
              <button type="button" role="menuitem" className="ep-menu-item ed-tap" disabled={vitrine.length === 0} onClick={() => setEditingVitrine(true)} style={{ padding: '8px 13px', fontSize: 13, display: 'flex', alignItems: 'center', gap: 9, width: '100%', textAlign: 'left' }}>
                Retirer de la vitrine
              </button>
              <div style={{ padding: '10px 13px', background: 'var(--surface2)', borderTop: '1px solid var(--line)', fontSize: 11, color: 'var(--muted)', lineHeight: 1.45, marginTop: 5 }}>
                La vitrine apparaît dans le rail du catalogue.
              </div>
            </Popover>
          </div>

          <div className="ep-card" style={{ padding: 17, display: 'flex', flexDirection: 'column', gap: 11 }}>
            <div style={{ ...tileLabel, letterSpacing: '.16em' }}>Contacts récents</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 11, fontSize: 12, lineHeight: 1.45 }}>
              {threads.length === 0 && <div style={{ color: 'var(--muted2)' }}>Aucun contact pour l&apos;instant.</div>}
              {threads.slice(0, 3).map((c) => {
                const days = Math.floor((Date.now() - Date.parse(c.lastMessageAt)) / DAY);
                const waiting = awaiting(c);
                return (
                  <div key={c.id}>
                    <b>{c.name}</b>
                    <br />
                    {waiting ? (
                      <span style={{ color: 'var(--red-text)', fontWeight: 700 }}>
                        {days < 1 ? 'envoyé aujourd’hui' : `sans réponse depuis ${days} j`}
                      </span>
                    ) : (
                      <span style={{ color: 'var(--muted2)' }}>{days < 1 ? 'répondu aujourd’hui' : `répondu il y a ${days} j`}</span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </aside>
      </div>

      {editingVitrine && (
        <VitrineModal initial={vitrine} onClose={() => setEditingVitrine(false)} onSaved={(r) => { setSavedVitrine(r.slots); setEditingVitrine(false); }} />
      )}
      {contact && <EditorContactModal workTitle={contact.title} members={contact.members} onClose={() => setContact(null)} />}
      {posting && <PostCallModal onClose={() => setPosting(false)} onCreated={() => setPosting(false)} />}
    </div>
  );
}
