import type { Prisma } from '@prisma/client';

/** CS-11: what the editor reads when the platform closes their proposal (the title only: no personal data). */
export const voidNotice = (title: string | null) => `Proposition close : compte supprimé${title ? ` (« ${title} »)` : ''}`;

/** CS-11: the one reason the platform closes a proposal today. */
export const VOID_ACCOUNT_ERASED = 'account_erased';
const OPEN = ['proposed', 'negotiation'];

/**
 * CS-11: close an open proposal as VOID, recorded as itself: status `void` and an event with no actor (the platform,
 * not a person) and its reason. Conditional on the proposal still being open; true when this call closed it. Runs
 * inside the caller's transaction (a signature attempt, or the account erasure).
 */
export async function voidContract(tx: Prisma.TransactionClient, contractId: string, at: Date): Promise<boolean> {
  const moved = await tx.contractProposal.updateMany({ where: { id: contractId, status: { in: OPEN } }, data: { status: 'void', updatedAt: at } });
  if (moved.count !== 1) return false;
  await tx.contractEvent.create({ data: { contractId, status: 'void', actorId: null, reason: VOID_ACCOUNT_ERASED, at } });
  return true;
}

/**
 * CS-11, at the source: the account `accountId` is being erased. Its open proposals that nobody can sign any more (at
 * most one OTHER rights-holder of the bound title left; none for a proposal bound to no title) are closed as void, in
 * the erasure's transaction. Returns what was closed, for the editors' notices after commit (no personal data in it).
 */
export async function voidContractsOfErasedTalent(tx: Prisma.TransactionClient, accountId: string, at: Date): Promise<{ id: string; editorId: string; title: string | null }[]> {
  const open = await tx.contractProposal.findMany({
    where: { talentId: accountId, status: { in: OPEN } },
    select: {
      id: true,
      editorId: true,
      work: { select: { title: true, creators: { where: { accountId: { not: accountId }, account: { deletedAt: null } }, select: { accountId: true } } } },
    },
  });
  const closed: { id: string; editorId: string; title: string | null }[] = [];
  for (const c of open) {
    if ((c.work?.creators.length ?? 0) >= 2) continue; // two rights-holders or more still sign between them
    if (await voidContract(tx, c.id, at)) closed.push({ id: c.id, editorId: c.editorId, title: c.work?.title ?? null });
  }
  return closed;
}
