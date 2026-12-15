// Studio 6A/6B « romans » — a novel's unit of work is the CHAPTER (no planches): it carries its own
// stage, « la main » (holder) and an objective in signes. ONE counting rule, shared by the API (the
// chemin de fer, counted from the stored draft) and the editor (live, from the open document).

export const NOVEL_STAGES = ['plan', 'brouillon', 'relecture', 'corrections', 'valide'] as const;
export type NovelStage = (typeof NOVEL_STAGES)[number];

export const NOVEL_STAGE_LABELS: Record<NovelStage, string> = {
  plan: 'Plan',
  brouillon: 'Brouillon',
  relecture: 'Relecture',
  corrections: 'Corrections',
  valide: 'Validé',
};

/** `Chapter.targetChars` column default — « signes sur 5 000 ». */
export const DEFAULT_TARGET_CHARS = 5000;
export const MAX_TARGET_CHARS = 10_000_000;

/** A novel project: the « Histoire (illustrée) » Studio type, or a work catalogued as a Roman. */
export const isNovelProject = (kind: string | null | undefined, format: string | null | undefined): boolean =>
  kind === 'Histoire (illustrée)' || format === 'Roman';

/** « signes » (French publishing): every character, spaces included — line and paragraph breaks are not. */
export function countSignes(text: string): number {
  let n = 0;
  for (const ch of text) if (ch !== '\n' && ch !== '\r') n++;
  return n;
}

type JsonNode = { type?: string; text?: string; content?: JsonNode[] };

function inlineText(node: JsonNode): string {
  return (node.content ?? []).map((c) => (c.type === 'hardBreak' ? '\n' : typeof c.text === 'string' ? c.text : inlineText(c))).join('');
}

/** The manuscript's text blocks from a stored TipTap JSON document, in order: one string per paragraph /
 *  heading (hard breaks as "\n"), empty blocks dropped. Wrappers (case blocks, lists, quotes) are walked. */
export function manuscriptParagraphs(doc: unknown): string[] {
  const out: string[] = [];
  const walk = (node: JsonNode | null | undefined): void => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'paragraph' || node.type === 'heading') {
      const text = inlineText(node);
      if (text.length > 0) out.push(text);
      return;
    }
    node.content?.forEach(walk);
  };
  walk(doc as JsonNode);
  return out;
}

/** The signes of a stored document — the same count the editor shows live (`countSignes` of its text). */
export const manuscriptSignes = (doc: unknown): number => countSignes(manuscriptParagraphs(doc).join(''));

/** What the reader shows (`Chapter.prose`): non-blank paragraphs separated by a blank line. */
export const manuscriptProse = (doc: unknown): string =>
  manuscriptParagraphs(doc)
    .filter((p) => p.trim())
    .join('\n\n');

/** « 38 min de lecture » — about 1 500 signes a minute (≈ 250 mots), at least a minute once written. */
export const readingMinutes = (signes: number): number => (signes <= 0 ? 0 : Math.max(1, Math.round(signes / 1500)));

/** One chapter of a novel, as the chemin de fer and the editor read it (`WorkspaceChapter.manuscript`). */
export interface NovelChapterState {
  stage: NovelStage;
  holderId: string | null;
  targetChars: number;
  /** Counted from the stored draft (`manuscriptSignes`); the open editor counts live with the same rule. */
  signes: number;
  /** Comments on the chapter's manuscript filed against its CURRENT version — they block « Validé »
   *  (a comment filed against an older version has been answered by a newer one, like CS-26). */
  openComments: number;
  /** ISO — the latest handoff/take on this chapter (« depuis 3 j »). */
  heldSince: string | null;
  /** ISO — when it reached its current stage (« validé le 12 août »). */
  stageSince: string | null;
}

/** PATCH /chapters/:id/manuscript — « Écriture »-gated; every field optional. */
export interface UpdateManuscriptChapterRequest {
  stage?: NovelStage;
  /** « Passer la main »: a current member of the group, or null for « Sans main ». */
  holderId?: string | null;
  targetChars?: number;
  /** « Glisser = réordonner »: the chapter's new 1-based place in the manuscript (renumbers the others). */
  position?: number;
}
