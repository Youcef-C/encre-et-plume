import type { RightsClause, RightsClauses, RightsSummary } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';

// CS-11: the rights rule, dependency-free so the publish gate, the release job, contests and contracts all read the
// same one without pulling in the projects services.

type RightsPrisma = Pick<PrismaService, 'workCreator' | 'rightsAgreement'>;

const AGREEMENT_INCLUDE = {
  consents: { select: { accountId: true, acceptedAt: true } },
  soleOwner: { select: { displayName: true } },
  createdBy: { select: { displayName: true } },
} as const;

/**
 * The rights state of a work: the agreement in force (its LATEST version, append-only) and the CURRENT members who
 * have not accepted that exact version. A solo work never waits: the owner's acceptance is implicit at first publish.
 * The one rule every consumer reads (publish gate, scheduled release, contest entry, contract context).
 */
export async function rightsStatus(prisma: RightsPrisma, workId: string) {
  const [members, agreement] = await Promise.all([
    prisma.workCreator.findMany({ where: { workId, retiredAt: null }, select: { accountId: true } }),
    prisma.rightsAgreement.findFirst({ where: { workId }, orderBy: { version: 'desc' }, include: AGREEMENT_INCLUDE }),
  ]);
  const ids = members.map((m) => m.accountId);
  return { agreement, solo: ids.length <= 1, pending: pendingConsents(ids, agreement?.consents) };
}

/** The pure rule: a solo work never waits; otherwise the current members with no consent on the latest version. */
export function pendingConsents(memberIds: string[], consents: { accountId: string }[] | undefined): string[] {
  if (memberIds.length <= 1) return [];
  const accepted = new Set(consents?.map((c) => c.accountId));
  return memberIds.filter((id) => !accepted.has(id));
}

/** True when the group granted `clause`: a solo work decides alone; a shared one needs a complete agreement granting it. */
export async function rightsAllow(prisma: RightsPrisma, workId: string, clause: RightsClause): Promise<boolean> {
  const s = await rightsStatus(prisma, workId);
  return s.solo || (s.pending.length === 0 && !!(s.agreement?.clauses as RightsClauses | undefined)?.[clause]);
}

/** The rights base as a publisher contract shows it (PE-4): no notes, no per-member detail. Pure: the caller loads
 *  the latest version (with its consents) and the current members in its own query. */
export function summarizeRights(
  latest: { version: number; ownershipModel: RightsSummary['ownershipModel']; clauses: unknown; soleOwner: { displayName: string } | null; consents: { accountId: string }[] } | undefined,
  memberIds: string[],
): RightsSummary | null {
  if (!latest) return null;
  return {
    version: latest.version,
    ownershipModel: latest.ownershipModel,
    soleOwnerName: latest.soleOwner?.displayName ?? null,
    clauses: latest.clauses as RightsClauses,
    complete: pendingConsents(memberIds, latest.consents).length === 0,
  };
}
