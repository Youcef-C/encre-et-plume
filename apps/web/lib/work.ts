// DR-3 — Work page "Œuvre" formatters + French labels. Types come from @encre-et-plume/shared;
// French copy lives here per lib/home.ts / lib/catalog.ts convention. Reuse formatLikeCount from
// lib/home for like/read/favorite counters — not reimplemented here.

/** 4.66 -> "4,7"; 4 -> "4" (French comma, one decimal, drop trailing ",0"). */
export function ratingLabel(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return rounded % 1 === 0 ? String(rounded) : rounded.toFixed(1).replace('.', ',');
}

/** "2024-03-14T00:00:00.000Z" -> "14 mars 2024" (fr-FR, UTC to match server-stored dates). */
export function chapterDateLabel(iso: string): string {
  return new Intl.DateTimeFormat('fr-FR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(iso));
}

/** ISO date -> capitalised month + year, e.g. "Mars 2024" (DÉTAILS « Depuis »). '' when null. */
export function sinceLabel(iso: string | null): string {
  if (!iso) return '';
  const label = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso));
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Cents -> whole-euro French label, e.g. 45000 -> "450" (funding goal current/target). */
export function formatEuros(cents: number): string {
  return (cents / 100).toLocaleString('fr-FR', { maximumFractionDigits: 0 });
}

/** MR-1 tier prices: 300 -> "3 €", 2550 -> "25,50 €" (cents shown only when there are some). */
export function formatPrice(cents: number): string {
  const euros = (cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
  return `${euros} €`;
}
