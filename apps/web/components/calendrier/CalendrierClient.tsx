'use client';

// DR-15 — « Calendrier » (/calendrier). Inferred story, the screen is not in the redesign: built with the shared
// tokens and the nearest redesign patterns. Induced deviations (record in .claude/pipeline/REDESIGN/plan.md):
// the segmented « Semaine / Mois » switch reuses the Studio « Chemin de fer / Table / Atelier » idiom as buttons;
// week days are day-grouped lists (headed columns on desktop, a single column under 1000px) rather than a
// table; filters are the OnBrand multi-selects with removable chips; « Mes séries » only for signed-in viewers.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { CATALOG_FORMATS, GENRES } from '@encre-et-plume/shared';
import type { ReleaseItem } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import { useSession } from '../../lib/session';
import { useAuthGate } from '../../lib/useAuthGate';
import { useAgeCleared } from '../../lib/ageGate';
import { coverStyle } from '../../lib/cover';
import { addDays, dayKey, dayStart, periodRange, shiftAnchor, type CalendarView } from '../../lib/calendrier';
import Cover18Overlay from '../age/Cover18Overlay';
import OnBrandMultiSelect from '../form/OnBrandMultiSelect';
import GenreChip from '../GenreChip';
import Parts from '../Parts';
import { ChevronLeftIcon, ChevronRightIcon, LockIcon } from '../icons';
import './calendrier.css';

const GENRE_OPTIONS = GENRES.map((g) => ({ value: g.fr, label: g.fr }));
const FORMAT_OPTIONS = CATALOG_FORMATS.map((f) => ({ value: f, label: f }));
const fr = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString('fr-FR', o);
const time = (iso: string) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

function ReleaseCard({ item, followed, onFollow, busy }: { item: ReleaseItem; followed: boolean; onFollow: (item: ReleaseItem) => void; busy?: boolean }) {
  const { account } = useSession();
  const cleared = useAgeCleared(account);
  const out = item.status === 'published';
  const when = new Date(item.releaseAt);
  const label = `${item.workTitle}, chapitre ${item.chapterNumber}${item.chapterTitle ? `, ${item.chapterTitle}` : ''}, ${out ? 'sorti le' : 'le'} ${fr(when, { day: 'numeric', month: 'long' })} à ${time(item.releaseAt)}${item.premium ? ', chapitre premium verrouillé' : ''}`;
  return (
    <li className="ep-cal-item ep-row-hover">
      <Link href={out && !item.premium ? `/lecteur/${item.workSlug}?chapitre=${item.chapterNumber}` : `/oeuvre/${item.workSlug}`} aria-label={label} className="ep-cal-link">
        <span className="ep-cal-time" aria-hidden="true">{time(item.releaseAt)}</span>
        <span className="ep-cal-cover" style={coverStyle(item.workId, item.cover)}>
          <Cover18Overlay is18plus={item.is18plus} cleared={cleared} label="Œuvre 18+" />
        </span>
        <span className="ep-cal-text" aria-hidden="true">
          <b>{item.workTitle}</b>
          <Parts lead items={[`Chapitre ${item.chapterNumber}`, item.chapterTitle]} />
        </span>
        <span className="ep-cal-badges" aria-hidden="true">
          {item.premium && <span className="ep-cal-badge"><LockIcon size={11} /> Premium</span>}
          {out && <span className="ep-cal-badge" data-out="true">Sorti</span>}
        </span>
      </Link>
      <button type="button" className={`ep-btn-compact ${followed ? 'ep-btn-compact--dark' : 'ep-btn-compact--secondary'} ep-cal-follow`} aria-pressed={followed} aria-busy={busy || undefined} aria-label={`Suivre les sorties de ${item.workTitle}`} onClick={() => onFollow(item)}>
        Suivre les sorties
      </button>
    </li>
  );
}

export default function CalendrierClient() {
  const { account } = useSession();
  const gate = useAuthGate(account);
  const [view, setView] = useState<CalendarView>('semaine');
  const [anchor, setAnchor] = useState(() => dayStart(new Date()));
  const [scope, setScope] = useState<'all' | 'mine'>('all');
  const [genre, setGenre] = useState<string[]>([]);
  const [format, setFormat] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [followError, setFollowError] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});

  const period = useMemo(() => periodRange(view, anchor), [view, anchor]);
  const fetchKey = [period.start.getTime(), period.end.getTime(), scope, genre.join(), format.join(), account?.id];
  const feed = useFetchState(
    () => api.getReleases({ from: period.start.toISOString(), to: period.end.toISOString(), scope: account ? scope : 'all', genre, format }),
    fetchKey,
  );
  const items = useMemo(() => feed.data?.items ?? [], [feed.data]);
  const byDay = useMemo(() => {
    const m = new Map<string, ReleaseItem[]>();
    for (const i of items) m.set(dayKey(new Date(i.releaseAt)), [...(m.get(dayKey(new Date(i.releaseAt))) ?? []), i]);
    return m;
  }, [items]);

  const todayKey = dayKey(new Date());
  const days = Array.from({ length: period.days }, (_, i) => addDays(period.start, i));
  const isFollowed = (i: ReleaseItem) => overrides[i.workId] ?? i.isFollowed;
  const follow = (i: ReleaseItem) => gate(() => void followNow(i));
  async function followNow(i: ReleaseItem) {
    const on = !isFollowed(i);
    setFollowError(false);
    setOverrides((o) => ({ ...o, [i.workId]: on }));
    try {
      await api.setReleaseFollow(i.workSlug, on);
    } catch {
      setOverrides((o) => ({ ...o, [i.workId]: !on }));
      setFollowError(true);
    }
  }
  const list = (ds: ReleaseItem[]) => (
    <ul className="ep-cal-list">
      {ds.map((i) => <ReleaseCard key={i.chapterId} item={i} followed={isFollowed(i)} onFollow={follow} busy={gate.pending} />)}
    </ul>
  );

  const label = view === 'semaine'
    ? `${fr(period.start, { day: 'numeric', month: 'long' })} au ${fr(addDays(period.end, -1), { day: 'numeric', month: 'long', year: 'numeric' })}`
    : fr(anchor, { month: 'long', year: 'numeric' });
  const noun = view === 'semaine' ? 'Semaine' : 'Mois';
  const empty = !feed.data || feed.state !== 'ready' ? false : items.length === 0;
  const selectedItems = selected ? byDay.get(selected) ?? [] : [];

  return (
    <div className="ep-cal">
      <header style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <span style={{ fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', fontWeight: 700, color: 'var(--muted2)' }}>Sorties</span>
        <h1 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 42, lineHeight: 0.94, textTransform: 'uppercase', margin: 0 }}>Calendrier des sorties</h1>
        <p style={{ fontSize: 14, color: 'var(--muted)', fontWeight: 500, margin: 0 }}>Les horaires sont affichés dans votre fuseau horaire.</p>
      </header>

      <div className="ep-cal-bar">
        <div className="ep-cal-views" role="group" aria-label="Vue">
          <button type="button" aria-pressed={view === 'semaine'} onClick={() => { setView('semaine'); setSelected(null); }}>Semaine</button>
          <button type="button" aria-pressed={view === 'mois'} onClick={() => { setView('mois'); setSelected(null); }}>Mois</button>
        </div>
        <div className="ep-cal-nav">
          <button type="button" className="ep-btn-secondary" aria-label={`${noun} précédent${view === 'semaine' ? 'e' : ''}`} onClick={() => setAnchor(shiftAnchor(view, anchor, -1))}><ChevronLeftIcon size={16} /></button>
          <button type="button" className="ep-btn-secondary" style={{ minHeight: 44 }} onClick={() => { setAnchor(dayStart(new Date())); setSelected(null); }}>Aujourd&apos;hui</button>
          <button type="button" className="ep-btn-secondary" aria-label={`${noun} suivant${view === 'semaine' ? 'e' : ''}`} onClick={() => setAnchor(shiftAnchor(view, anchor, 1))}><ChevronRightIcon size={16} /></button>
        </div>
        <span className="ep-cal-period" aria-live="polite">{label}</span>
      </div>

      <div className="ep-cal-bar" role="group" aria-label="Filtres">
        {account && (
          <div className="ep-cal-views" role="group" aria-label="Portée">
            <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>Toutes les sorties</button>
            <button type="button" aria-pressed={scope === 'mine'} onClick={() => setScope('mine')}>Mes séries</button>
          </div>
        )}
        <OnBrandMultiSelect label="Genre" options={GENRE_OPTIONS} values={genre} onChange={setGenre} searchable />
        <OnBrandMultiSelect label="Format" options={FORMAT_OPTIONS} values={format} onChange={setFormat} />
        {genre.map((g) => <GenreChip key={g} label={g} onRemove={() => setGenre(genre.filter((x) => x !== g))} />)}
        {format.map((f) => <GenreChip key={f} label={f} onRemove={() => setFormat(format.filter((x) => x !== f))} />)}
      </div>

      {followError && <p role="alert" style={{ margin: 0, fontSize: 13, fontWeight: 700, color: 'var(--red-text)' }}>Impossible de modifier le suivi, réessayez.</p>}
      {feed.data?.truncated && <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>Trop de sorties sur cette période, la liste est incomplète. Choisissez une période plus courte ou ajoutez un filtre.</p>}

      <div aria-live="polite">
        {feed.state === 'loading' && <div role="status" aria-label="Chargement du calendrier…" className="ep-skeleton-delayed ep-card" style={{ minHeight: 240 }} />}
        {feed.state === 'error' && (
          <div role="alert" className="ep-card" style={{ padding: '30px 18px', textAlign: 'center' }}>
            <p style={{ margin: '0 0 12px', fontWeight: 700 }}>Impossible de charger le calendrier.</p>
            <button type="button" className="ep-btn-secondary" style={{ minHeight: 44 }} onClick={feed.retry}>Réessayer</button>
          </div>
        )}
        {empty && (
          <div className="ep-card" style={{ padding: '30px 18px', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}>
            {scope === 'mine' && account ? (
              <p style={{ margin: 0, fontWeight: 700 }}>Aucune sortie de vos séries {view === 'semaine' ? 'cette semaine' : 'ce mois-ci'}. Suivez les sorties d&apos;une œuvre avec « Suivre les sorties » pour la retrouver ici.</p>
            ) : (
              <p style={{ margin: 0, fontWeight: 700 }}>Aucune sortie programmée {view === 'semaine' ? 'cette semaine' : 'ce mois-ci'}</p>
            )}
            <Link href="/decouvrir" className="ep-btn-primary" style={{ padding: '10px 18px', textDecoration: 'none', minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>Découvrir</Link>
          </div>
        )}
      </div>

      {feed.state === 'ready' && !empty && view === 'semaine' && (
        <section className="ep-cal-week" aria-label={`Semaine du ${label}`}>
          {days.map((d) => {
            const k = dayKey(d);
            const ds = byDay.get(k) ?? [];
            return (
              <section key={k} className="ep-cal-day" data-today={k === todayKey} aria-labelledby={`cal-${k}`}>
                <h3 id={`cal-${k}`}>
                  <span>{fr(d, { weekday: 'short', day: 'numeric' })}</span>
                  {k === todayKey && <span aria-current="date">Aujourd&apos;hui</span>}
                </h3>
                {ds.length ? list(ds) : <span style={{ fontSize: 12, color: 'var(--muted2)' }}>Aucune sortie</span>}
              </section>
            );
          })}
        </section>
      )}

      {feed.state === 'ready' && !empty && view === 'mois' && (
        <>
          <div className="ep-cal-month" role="group" aria-label={`Mois de ${label}`}>
            {days.slice(0, 7).map((d) => <span key={d.getDay()} className="ep-cal-dow" aria-hidden="true">{fr(d, { weekday: 'short' })}</span>)}
            {days.map((d) => {
              const k = dayKey(d);
              const n = byDay.get(k)?.length ?? 0;
              return (
                <button
                  key={k}
                  type="button"
                  className="ep-cal-cell"
                  data-out={d.getMonth() !== anchor.getMonth()}
                  data-today={k === todayKey}
                  aria-pressed={selected === k}
                  aria-current={k === todayKey ? 'date' : undefined}
                  aria-label={`${fr(d, { weekday: 'long', day: 'numeric', month: 'long' })}, ${n === 0 ? 'aucune sortie' : n === 1 ? '1 sortie' : `${n} sorties`}${k === todayKey ? ', aujourd’hui' : ''}`}
                  onClick={() => setSelected(selected === k ? null : k)}
                >
                  {d.getDate()}
                  {n > 0 && <span className="ep-cal-count">{n}</span>}
                </button>
              );
            })}
          </div>
          {selected && (
            <section className="ep-cal-day" aria-label="Sorties du jour choisi">
              <h3 id="cal-selected">{fr(new Date(selected + 'T00:00:00'), { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
              {selectedItems.length ? list(selectedItems) : <span style={{ fontSize: 13, color: 'var(--muted2)' }}>Aucune sortie ce jour-là</span>}
            </section>
          )}
        </>
      )}
    </div>
  );
}
