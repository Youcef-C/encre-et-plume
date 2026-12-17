'use client';

// PE-2 — « Radar de talents » (/espace-editeur/talents). The redesign draws the Espace éditeur head
// (kicker, Anton title, rule-under-header card with hairline rows) but not this list, so the radar
// reuses those patterns and the shared OnBrandSelect (filters auto-apply on change).
// PE-3: the « Shortlist » star toggles each row; the same component renders the shortlist view
// (view="shortlist", /espace-editeur/shortlist). PE-4: « Proposer un contrat » opens the contract modal;
// ink (dark) like the redesign's row action « Contacter », red stays the page's states. Task 32: « Contacter » just before
// it opens the publisher contact flow (EditorContactModal) for that one talent; the server applies its DM policy and blocks.
// Task 33: the radar opens on « Votre ligne éditoriale » (EditorialLineBand), the line its compatibility reads; the
// metric explains itself (InfoTip) and reads « À définir » until a line exists.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  CONTINENTS,
  GENRES,
  PARTNER_AVAILABILITIES,
  PARTNER_REGIONS,
  type PartnerAvailability,
  type TalentDto,
  type TalentSort,
  type TalentsResponse,
} from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { ROLE_LABEL } from '../../lib/calls';
import { useFetchState } from '../../lib/useFetchState';
import OnBrandSelect from '../form/OnBrandSelect';
import { ArrowUpIcon, BrushIcon, PenNibIcon, StarIcon } from '../icons';
import { dotAvatar } from '../oeuvre/Sidebar';
import ContractProposalModal from '../contrats/ContractProposalModal';
import EditorContactModal from './EditorContactModal';
import InfoTip from '../InfoTip';
import EditorialLineBand from './EditorialLineBand';
import { useReadOnly } from '../../lib/viewAs';
import './espace-editeur.css';

const SORT_LABEL: Record<TalentSort, string> = { growth: 'croissance', abonnes: 'abonnés', works: 'œuvres complètes' };
const PAGE_SIZE = 20;

const fmt = (n: number) => n.toLocaleString('fr-FR');
const plural = (n: number, one: string, many: string) => `${fmt(n)} ${n > 1 ? many : one}`;

const metricLabel = { fontSize: 10, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700 } as const;

function Metric({ label, children, aria, tip }: { label: string; children: React.ReactNode; aria?: string; tip?: React.ReactNode }) {
  return (
    <span className="tr-metric" role={aria ? "group" : undefined} aria-label={aria}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
        <span aria-hidden={aria ? true : undefined} style={metricLabel}>{label}</span>
        {/* A short box: the tip's 20px button must not push this value below its neighbours'. */}
        {tip && <span style={{ display: 'inline-flex', alignItems: 'center', height: 12 }}>{tip}</span>}
      </span>
      <b aria-hidden={aria ? true : undefined} style={{ fontSize: 14 }}>{children}</b>
    </span>
  );
}

const LINE_TIP = (
  <InfoTip label="Comment se calcule la ligne éditoriale">
    Part des genres et étiquettes de votre ligne éditoriale que couvrent les œuvres publiées et le profil de cette personne.
  </InfoTip>
);
const defineClass = 'ep-btn-compact ep-btn-compact--secondary ed-tap';

/** `onDefine` opens the radar's editorial-line editor; without it (the shortlist) « À définir » leads to the radar. */
function TalentRow({ t, on, busy, onToggle, onContact, onPropose, onDefine }: { t: TalentDto; on: boolean; busy: boolean; onToggle: () => void; onContact: () => void; onPropose: () => void; onDefine?: () => void }) {
  const Icon = t.role === 'dessinateur' ? BrushIcon : PenNibIcon;
  const growth = t.growth30d;
  const score = t.editorialCompatibility;
  const { lock } = useReadOnly(); // « Voir en tant que »
  return (
    <li className="ed-row tr-row">
      <span aria-hidden="true" style={dotAvatar(44, t.avatar)} />
      <span className="tr-id">
        <Link href={`/${t.slug}`} style={{ fontSize: 14, fontWeight: 700, color: 'inherit' }}>{t.name}</Link>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'var(--muted2)' }}>
          <span className="tr-chip">
            <Icon size={13} />
            {ROLE_LABEL[t.role]}
          </span>
          {t.city && <span>{t.city}</span>}
        </span>
      </span>
      <span className="tr-metrics">
        <Metric label="abonnés">{fmt(t.abonnes)}</Metric>
        <Metric
          label="30 jours"
          aria={`Croissance sur 30 jours : plus ${growth} pour cent`}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            <span aria-hidden="true" style={{ display: 'inline-flex' }}>
              <ArrowUpIcon size={13} />
            </span>
            {growth} %
          </span>
        </Metric>
        <Metric label="œuvres complètes">{plural(t.completedWorks, 'œuvre', 'œuvres')}</Metric>
        {score !== null ? (
          <Metric label="ligne éditoriale" tip={LINE_TIP} aria={`Compatibilité avec votre ligne éditoriale : ${score} pour cent`}>
            {score} %
          </Metric>
        ) : (
          <Metric label="ligne éditoriale" tip={LINE_TIP}>
            {onDefine
              ? <button type="button" className={defineClass} onClick={onDefine} {...lock}>À définir</button>
              : <Link href="/espace-editeur/talents" className={defineClass} style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>À définir</Link>}
          </Metric>
        )}
      </span>
      <span className="ep-row-actions">
        <button
          type="button"
          className="ep-btn-secondary ed-tap"
          aria-pressed={on}
          aria-label={on ? 'Retirer de la shortlist' : 'Ajouter à la shortlist'}
          disabled={busy}
          {...lock}
          onClick={onToggle}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          <StarIcon size={14} style={on ? undefined : { fill: 'none' }} />
          Shortlist
        </button>
        <button type="button" className="ep-btn-compact ep-btn-compact--secondary ed-tap" aria-label={`Contacter, ${t.name}`} onClick={onContact} {...lock}>
          Contacter
        </button>
        <button
          type="button"
          className="ep-btn-dark ed-tap"
          aria-label={`Proposer un contrat, ${t.name}`}
          onClick={onPropose}
          {...lock}
          style={{ whiteSpace: 'nowrap' }}
        >
          Proposer un contrat
        </button>
      </span>
    </li>
  );
}

const GENRE_OPTIONS = GENRES.map((g) => ({ value: g.id, label: g.fr }));

export default function TalentRadarClient({ view = 'radar' }: { view?: 'radar' | 'shortlist' }) {
  const isShortlist = view === 'shortlist';
  // Optimistic star state per talent (overrides the fetched flag); `busy` = request in flight.
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<string | null>(null);
  const [proposing, setProposing] = useState<TalentDto | null>(null);
  const [contacting, setContacting] = useState<TalentDto | null>(null);
  const [editingLine, setEditingLine] = useState(false);
  const { readOnly } = useReadOnly();
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(id);
  }, [toast]);
  const toggle = async (t: TalentDto) => {
    if (readOnly) return; // no optimistic flip in « Voir en tant que » (like useReaction)
    const was = marks[t.creatorId] ?? t.shortlisted;
    setMarks((m) => ({ ...m, [t.creatorId]: !was }));
    setBusy((b) => ({ ...b, [t.creatorId]: true }));
    try {
      await (was ? api.removeFromShortlist(t.creatorId) : api.addToShortlist(t.creatorId));
    } catch {
      setMarks((m) => ({ ...m, [t.creatorId]: was }));
      setToast("Impossible d'enregistrer dans la shortlist.");
    } finally {
      setBusy((b) => ({ ...b, [t.creatorId]: false }));
    }
  };
  const [genre, setGenre] = useState('');
  const [region, setRegion] = useState('');
  const [dispo, setDispo] = useState<PartnerAvailability | ''>('');
  const [sort, setSort] = useState<TalentSort>('growth');
  const [order, setOrder] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);

  const q = new URLSearchParams({ sort, order, page: String(page), pageSize: String(PAGE_SIZE) });
  if (genre) q.set('genre', genre);
  if (region) q.set('region', region);
  if (dispo) q.set('dispoSignature', dispo);
  const feed = useFetchState(() => (isShortlist ? api.getShortlist(q) : api.getTalents(q)), [q.toString(), isShortlist]);

  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };
  const filterStyle = { width: 'auto', padding: '8px 12px' } as const;
  // A filter change refetches: keep the previous rows (dimmed) instead of flashing the skeleton.
  const lastReady = useRef<TalentsResponse | null>(null);
  if (feed.state === 'ready' && feed.data) lastReady.current = feed.data;
  const shown = feed.data ?? lastReady.current;
  const refetching = feed.state === 'loading' && !!shown;
  const total = shown?.total ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="ed-root" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <div className="ed-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
          <h2 className="ed-title">{isShortlist ? 'Shortlist' : 'Radar de talents'}</h2>
          <p style={{ fontSize: 15, color: 'var(--muted)', fontWeight: 500, margin: 0 }}>
            {isShortlist ? 'Les talents que vous suivez de près, visibles par vous seul.' : 'Des artistes déjà suivis et lus, classés pour votre repérage.'}
          </p>
        </div>
        <Link href={isShortlist ? '/espace-editeur/talents' : '/espace-editeur/shortlist'} className="ep-btn-secondary ed-tap" style={{ fontSize: 12, padding: '9px 13px', display: 'inline-flex', alignItems: 'center' }}>
          {isShortlist ? 'Radar de talents' : 'Shortlist'}
        </Link>
      </div>

      <div className="ed-body">
        <section className="ep-card ed-main" aria-labelledby="tr-title" style={{ overflow: 'hidden', gap: 0 }}>
          <div style={{ padding: '13px 16px', borderBottom: '2px solid var(--ink)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 id="tr-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 15, textTransform: 'uppercase', margin: 0 }}>
              Talents
            </h2>
            <div style={{ flex: 1 }} />
            <OnBrandSelect aria-label="Genre" value={genre} onChange={(e) => reset(setGenre)(e.target.value)} className="ed-tap" style={filterStyle}>
              <option value="">Genre : tous</option>
              {GENRE_OPTIONS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
            </OnBrandSelect>
            <OnBrandSelect aria-label="Région" value={region} onChange={(e) => reset(setRegion)(e.target.value)} className="ed-tap" style={filterStyle} searchable>
              <option value="">Région : toutes</option>
              {CONTINENTS.map((c) => <option key={c.fr} value={c.fr}>{c.fr}</option>)}
              {PARTNER_REGIONS.map((r) => <option key={r} value={r}>{r}</option>)}
            </OnBrandSelect>
            <OnBrandSelect aria-label="Disponibilité pour une signature" value={dispo} onChange={(e) => reset(setDispo)(e.target.value as PartnerAvailability | '')} className="ed-tap" style={filterStyle}>
              <option value="">Dispo signature : toutes</option>
              {PARTNER_AVAILABILITIES.map((a) => <option key={a.key} value={a.key}>{a.fr}</option>)}
            </OnBrandSelect>
            <OnBrandSelect aria-label="Trier par" value={sort} onChange={(e) => reset(setSort)(e.target.value as TalentSort)} className="ed-tap" style={filterStyle}>
              {(Object.keys(SORT_LABEL) as TalentSort[]).map((k) => <option key={k} value={k}>{`Trié par ${SORT_LABEL[k]}`}</option>)}
            </OnBrandSelect>
            <button
              type="button"
              className="ep-btn-secondary ed-tap"
              aria-label={order === 'desc' ? 'Ordre décroissant, passer en croissant' : 'Ordre croissant, passer en décroissant'}
              onClick={() => reset(setOrder)(order === 'desc' ? 'asc' : 'desc')}
              style={{ padding: '8px 12px', display: 'inline-flex', alignItems: 'center' }}
            >
              <span aria-hidden="true" style={{ display: 'inline-flex', transform: order === 'desc' ? 'rotate(180deg)' : undefined }}>
                <ArrowUpIcon size={14} />
              </span>
            </button>
          </div>

          {!isShortlist && <EditorialLineBand editing={editingLine} onEditingChange={setEditingLine} onSaved={feed.retry} />}

          {feed.state === 'loading' && !shown?.items.length && (
            <ul role="status" aria-label="Chargement des talents" className="ep-skeleton-delayed" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {Array.from({ length: 5 }).map((_, i) => (
                <li key={i} className="ed-row" style={{ minHeight: 72 }}>
                  <span style={{ ...dotAvatar(44, null), opacity: 0.4 }} />
                  <span style={{ flex: 1, height: 12, borderRadius: 4, background: 'var(--line)' }} />
                </li>
              ))}
            </ul>
          )}

          {feed.state === 'error' && (
            <div role="alert" style={{ padding: '30px 16px', textAlign: 'center' }}>
              <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>{isShortlist ? 'Impossible de charger la shortlist.' : 'Impossible de charger le radar.'}</p>
              <button type="button" onClick={feed.retry} className="ep-btn-primary">Réessayer</button>
            </div>
          )}

          {!refetching && feed.state === 'ready' && shown && shown.items.length === 0 && (
            <p style={{ color: 'var(--muted)', fontSize: 14, padding: '30px 16px', margin: 0 }}>
              {isShortlist && !genre && !region && !dispo ? 'Votre shortlist est vide.' : 'Aucun talent ne correspond à ces filtres.'}
            </p>
          )}

          {feed.state !== 'error' && shown && shown.items.length > 0 && (
            <div aria-busy={refetching} style={{ opacity: refetching ? 0.5 : 1, transition: 'opacity .15s' }}>
              <ul aria-label="Talents" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {shown.items.map((t) => (
                  <TalentRow
                    key={t.creatorId}
                    t={t}
                    on={marks[t.creatorId] ?? t.shortlisted}
                    busy={!!busy[t.creatorId]}
                    onToggle={() => toggle(t)}
                    onContact={() => setContacting(t)}
                    onPropose={() => setProposing(t)}
                    onDefine={isShortlist ? undefined : () => setEditingLine(true)}
                  />
                ))}
              </ul>
              {lastPage > 1 && (
                <nav aria-label="Pagination" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 12, fontSize: 12 }}>
                  <button type="button" className="ep-btn-secondary ed-tap" disabled={page <= 1} onClick={() => setPage(page - 1)} style={{ padding: '7px 12px' }}>Précédent</button>
                  <span aria-live="polite">Page {page} sur {lastPage}</span>
                  <button type="button" className="ep-btn-secondary ed-tap" disabled={page >= lastPage} onClick={() => setPage(page + 1)} style={{ padding: '7px 12px' }}>Suivant</button>
                </nav>
              )}
            </div>
          )}
        </section>
      </div>
      {proposing && <ContractProposalModal talent={proposing} onClose={() => setProposing(null)} />}
      {contacting && (
        <EditorContactModal
          members={[{ id: contacting.creatorId, name: contacting.name, slug: contacting.slug, role: contacting.role, city: contacting.city, avatar: contacting.avatar }]}
          onClose={() => setContacting(null)}
        />
      )}
      {toast && (
        <div role="alert" className="ep-card" style={{ position: 'fixed', left: 16, right: 16, bottom: 16, maxWidth: 420, margin: '0 auto', padding: '12px 16px', fontSize: 13, fontWeight: 700, color: 'var(--red-text)', zIndex: 50 }}>
          {toast}
        </div>
      )}
    </div>
  );
}
