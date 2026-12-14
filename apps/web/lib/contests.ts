// PUB-7: deadline wording for contests ("clôture dans 30 j"), exposed as text for screen readers.
const DAY = 86_400_000;

export function deadlineLabel(deadline: string | null, now: number = Date.now()): string {
  if (!deadline) return 'Sans date limite';
  const left = new Date(deadline).getTime() - now;
  if (left <= 0) return 'Concours clôturé';
  if (left < DAY) return 'Clôture aujourd’hui';
  return `Clôture dans ${Math.ceil(left / DAY)} j`;
}

/** « 812 planches reçues » style count. */
export const entryCountLabel = (n: number) => `${n} ${n > 1 ? 'participations reçues' : 'participation reçue'}`;

export const rankLabel = (rank: number) => (rank === 1 ? '1er' : `${rank}e`);
