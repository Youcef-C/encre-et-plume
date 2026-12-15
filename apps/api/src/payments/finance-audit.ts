import { ConflictException } from '@nestjs/common';
import { Prisma, type FinanceAudit, type PrismaClient } from '@prisma/client';
import type { AdminFinanceAction, ERASED_BALANCE_FORFEIT, FinanceActionResult } from '@encre-et-plume/shared';

type Tx = Prisma.TransactionClient;

export interface FinanceAuditEntry {
  /** The admin; null for the platform's own act (MR-6 × F-14: an erased account's old balance, `erased_balance_forfeit`). */
  actorId: string | null;
  action: AdminFinanceAction | typeof ERASED_BALANCE_FORFEIT;
  targetType: 'payment' | 'account' | 'dispute' | 'subscription';
  targetId: string;
  amountCents?: number | null;
  reason: string;
  idempotencyKey: string;
}

/**
 * AD-12: an admin financial action's audit row, written INSIDE the transaction of the change it records. Its unique
 * idempotency key is what makes the action happen once: a second transaction with the same key fails here and rolls
 * back whole. The AD-10 trigger mirrors it into UserActionLog in the same transaction.
 */
export function recordFinanceAudit(tx: Tx, e: FinanceAuditEntry): Promise<FinanceAudit> {
  return tx.financeAudit.create({ data: { ...e, amountCents: e.amountCents ?? null } });
}

const toResult = (a: FinanceAudit, replayed: boolean): FinanceActionResult => ({
  id: a.id,
  action: a.action as AdminFinanceAction,
  amountCents: a.amountCents,
  reason: a.reason,
  createdAt: a.createdAt.toISOString(),
  replayed,
});

/** The FinanceAudit idempotency key is already used (a replay, or a racing writer). */
export const isKeyTaken = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && JSON.stringify(e.meta?.target ?? '').includes('idempotencyKey');

/**
 * Runs an action once per key. A key already used answers the action it recorded (a retried click, a lost response)
 * without writing anything; used for ANOTHER action or target, it is a 409. `write` returns after its transaction
 * committed (side effects after commit stay its own). Two requests racing with one key: the second's transaction fails
 * on the unique key (answered as the replay) or on the domain's own guard (a 409), never a second write.
 */
export async function onceByKey(
  prisma: Pick<PrismaClient, 'financeAudit'>,
  e: Pick<FinanceAuditEntry, 'idempotencyKey' | 'action' | 'targetId'>,
  write: () => Promise<unknown>,
): Promise<FinanceActionResult> {
  const replay = async () => {
    const first = await prisma.financeAudit.findUnique({ where: { idempotencyKey: e.idempotencyKey } });
    if (!first) return null;
    if (first.action !== e.action || first.targetId !== e.targetId) throw new ConflictException('Cette confirmation a déjà servi pour une autre action : recommencez.');
    return toResult(first, true);
  };
  const done = await replay();
  if (done) return done;
  try {
    await write();
  } catch (err) {
    if (!isKeyTaken(err)) throw err;
    const raced = await replay();
    if (raced) return raced;
    throw err;
  }
  return toResult(await prisma.financeAudit.findUniqueOrThrow({ where: { idempotencyKey: e.idempotencyKey } }), false);
}
