// Studio 6A/6B « romans » — the small helpers the chemin de fer and the éditeur share.
import { DEFAULT_TARGET_CHARS, type NovelChapterState, type NovelStage, type WorkspaceChapter } from '@encre-et-plume/shared';

/** Stage colours, analogous to the planches' STAGE_META (the redesign's stage A–D greys + red). */
export const NOVEL_STAGE_META: Record<NovelStage, { label: string; color: string }> = {
  plan: { label: 'Plan', color: 'var(--stage-a)' },
  brouillon: { label: 'Brouillon', color: 'var(--stage-b)' },
  relecture: { label: 'Relecture', color: 'var(--stage-c)' },
  corrections: { label: 'Corrections', color: 'var(--red)' },
  valide: { label: 'Validé', color: 'var(--stage-d)' },
};

export const pad = (n: number) => String(n).padStart(2, '0');
export const fmt = (n: number) => n.toLocaleString('fr-FR');
export const firstName = (name: string) => name.split(' ')[0] ?? name;

/** A novel chapter's state, with the column defaults when the workspace predates the field. */
export function stateOf(c: WorkspaceChapter): NovelChapterState {
  return c.manuscript ?? { stage: 'plan', holderId: null, targetChars: DEFAULT_TARGET_CHARS, signes: 0, openComments: 0, heldSince: null, stageSince: null };
}

/** « 70 % » — a validated chapter is done whatever its length. */
export const pctOf = (m: NovelChapterState) => (m.stage === 'valide' ? 100 : Math.min(100, Math.round((m.signes / Math.max(1, m.targetChars)) * 100)));

/** « 3 j » / « 5 h » since an ISO date. */
export function since(iso: string): string {
  const ms = Math.max(0, Date.now() - new Date(iso).getTime());
  return ms < 86_400_000 ? `${Math.max(1, Math.floor(ms / 3_600_000))} h` : `${Math.floor(ms / 86_400_000)} j`;
}

/** The Chapitres tab (the Studio's default tab) in a view: chemin de fer, table, or éditeur. */
export const novelHref = (slug: string, chNumber: number | undefined, view?: 'table' | 'editeur') => {
  const qs = [view ? `view=${view}` : null, chNumber != null ? `ch=${chNumber}` : null].filter(Boolean).join('&');
  return `/projet/${slug}${qs ? `?${qs}` : ''}`;
};
