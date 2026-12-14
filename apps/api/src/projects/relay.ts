// Studio rework 2C « Journal du relais » — the ONE place a relay event is written. Append-only: who
// handed which planche to whom, who took or released it, which stage it reached. Called inside the
// write that changes the page (pass the transaction client) so the journal never disagrees with it.

import type { RelayKind } from '@encre-et-plume/shared';

/** The narrow Prisma surface this needs — satisfied by PrismaService AND a $transaction tx. */
export type RelayTx = { relayEvent: { create(args: { data: RelayEventData }): Promise<unknown> } };

export type { RelayKind };

export interface RelayEventData {
  projectId: string;
  pageId?: string | null;
  chapterId?: string | null;
  actorId: string;
  toId?: string | null;
  kind: RelayKind;
  stage?: string | null;
  note?: string | null;
}

export function recordRelay(tx: RelayTx, data: RelayEventData): Promise<unknown> {
  return tx.relayEvent.create({ data });
}

/**
 * The relay meaning of an assignee change. « La main » is the FIRST assignee (studio.md D3), so only a
 * change of that holder is a relay event: same holder → null (nothing to log).
 */
export function holderChange(
  actorId: string,
  before: string[],
  after: string[],
): { kind: 'handoff' | 'take' | 'release'; toId: string | null } | null {
  const was = before[0] ?? null;
  const now = after[0] ?? null;
  if (was === now) return null;
  if (now === null) return { kind: 'release', toId: null };
  return { kind: now === actorId ? 'take' : 'handoff', toId: now };
}
