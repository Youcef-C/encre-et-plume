'use client';

// Task 36: the statistics pages' period and filters, above every section. Presets « 7 j » to « 12 mois » or
// « Personnalisée » (two dates, applied as soon as the pair is valid, the reason shown otherwise), « Genre » (the F-20
// vocabulary, OnBrandMultiSelect, chosen genres as removable chips) and « Format ». Everything applies on change.
import { useEffect, useState } from 'react';
import { GENRES, TREND_WINDOWS, addDays, trendPeriod } from '@encre-et-plume/shared';
import OnBrandMultiSelect from '../form/OnBrandMultiSelect';
import OnBrandSelect from '../form/OnBrandSelect';
import GenreChip from '../GenreChip';
import type { TrendsQueryState } from './useTrendsQuery';
import './stats.css';

// 18+ genres are left out: the trends never count an 18+ work.
const GENRE_OPTIONS = GENRES.filter((g) => !g.plus18).map((g) => ({ value: g.id, label: g.fr }));
const GENRE_FR = new Map(GENRES.map((g) => [g.id, g.fr]));
const PRESET_LABEL: Record<number, string> = { 7: '7 j', 30: '30 j', 90: '90 j', 365: '12 mois' };
const btn = (on: boolean) => `${on ? 'ep-btn-dark' : 'ep-btn-secondary'} st-tap`;

export default function TrendsToolbar({ q }: { q: TrendsQueryState }) {
  const yesterday = addDays(new Date().toISOString().slice(0, 10), -1);
  // The dates as typed; the URL only takes a valid pair.
  const [draft, setDraft] = useState({ from: q.from, to: q.to });
  useEffect(() => setDraft({ from: q.from, to: q.to }), [q.from, q.to]);
  const custom = q.custom;
  const draftError = custom && draft.from && draft.to ? trendPeriod(draft) : null;

  const typeDate = (k: 'from' | 'to', v: string) => {
    const next = { ...draft, [k]: v };
    setDraft(next);
    if (next.from && next.to && typeof trendPeriod(next) !== 'string') q.setCustom(next.from, next.to);
  };
  const pickCustom = () => {
    // Starts from the period on screen, so nothing changes until a date does.
    const p = typeof q.period === 'string' ? trendPeriod({}) : q.period;
    if (typeof p !== 'string') q.setCustom(p.from, p.to);
  };

  return (
    <div className="st-toolbar">
      <div className="st-presets" role="group" aria-label="Période">
        {TREND_WINDOWS.map((w) => (
          <button
            key={w}
            type="button"
            aria-pressed={!custom && q.days === w}
            onClick={() => q.setPreset(w)}
            className={btn(!custom && q.days === w)}
          >
            {PRESET_LABEL[w]}
          </button>
        ))}
        <button type="button" aria-pressed={custom} onClick={pickCustom} className={btn(custom)}>
          Personnalisée
        </button>
      </div>
      {custom && (
        <fieldset className="st-dates">
          <legend className="sr-only">Période personnalisée</legend>
          <label>
            Du
            <input type="date" className="ep-input" max={yesterday} value={draft.from} onChange={(e) => typeDate('from', e.target.value)} />
          </label>
          <label>
            Au
            <input type="date" className="ep-input" max={yesterday} value={draft.to} onChange={(e) => typeDate('to', e.target.value)} />
          </label>
        </fieldset>
      )}
      <div className="st-filter">
        <span aria-hidden="true">Genre</span>
        <OnBrandMultiSelect label="Genre" options={GENRE_OPTIONS} values={q.genre} onChange={q.setGenre} searchable />
      </div>
      <div className="st-filter">
        <span aria-hidden="true">Format</span>
        <OnBrandSelect aria-label="Format" value={q.format} onChange={(e) => q.setFormat(e.target.value)} style={{ minHeight: 44 }}>
          <option value="">Tous</option>
          <option value="manga">Manga</option>
          <option value="histoire">Histoire</option>
        </OnBrandSelect>
      </div>
      {typeof draftError === 'string' && (
        <p role="alert" className="st-error">
          {draftError}
        </p>
      )}
      {q.genre.length > 0 && (
        <ul className="st-chips" aria-label="Genres choisis">
          {q.genre.map((id) => (
            <li key={id}>
              <GenreChip label={GENRE_FR.get(id) ?? id} onRemove={() => q.setGenre(q.genre.filter((g) => g !== id))} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
