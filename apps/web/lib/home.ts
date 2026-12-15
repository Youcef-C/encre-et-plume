// DR-1 / 4A — Accueil formatters. Types come from @encre-et-plume/shared; French copy lives here per
// existing convention (see lib/api.ts note in backend-notes.md).

/** 8100 → "8,1k", 4000 → "4k", 570 → "570" (French comma, one decimal, drop ",0"). */
export function formatLikeCount(n: number): string {
  if (n < 1000) return String(n);
  const k = Math.round(n / 100) / 10;
  const str = k % 1 === 0 ? String(k) : k.toFixed(1).replace('.', ',');
  return `${str}k`;
}

/** Ceil days until releaseAt → "dans N j" (clamped at 0). */
export function countdownLabel(releaseAt: string, now: Date = new Date()): string {
  const days = Math.ceil((new Date(releaseAt).getTime() - now.getTime()) / 86_400_000);
  return `dans ${Math.max(days, 0)} j`;
}

/**
 * Hero eyebrow « Chapitre 12 · publié ce matin »: today before noon → « publié ce matin », later today
 * → « publié aujourd'hui », then « hier », « il y a N jours » (< 7), else « le 9 septembre ».
 * Calendar days in the viewer's local time.
 */
export function publishedLabel(publishedAt: string, now: Date = new Date()): string {
  const d = new Date(publishedAt);
  const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((dayStart(now) - dayStart(d)) / 86_400_000);
  if (days <= 0) return d.getHours() < 12 ? 'publié ce matin' : "publié aujourd'hui";
  if (days === 1) return 'publié hier';
  if (days < 7) return `publié il y a ${days} jours`;
  return `publié le ${new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' }).format(d)}`;
}
