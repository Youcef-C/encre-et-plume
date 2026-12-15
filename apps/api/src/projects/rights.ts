import { Prisma } from '@prisma/client';
import { RIGHTS_CLAUSES, RIGHTS_DEFAULT_CLAUSES, type RightsClause, type RightsClauses, type RightsOwnershipModel, type RightsSummary } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';

// CS-11: the rights rule, dependency-free so the publish gate, the release job, contests and contracts all read the
// same one without pulling in the projects services.
//
// RIGHTS-HOLDERS (review ruling, CPI L113-3: an œuvre de collaboration is the joint property of its co-authors): every
// credited co-author of the work, current OR former (a retired WorkCreator keeps the credit, so it keeps the rights).
// An erased account (F-14 tombstone) is still a part owner (owner 2026-12-15) but can neither consent nor sign: this
// rule, the consent set and the signer set read the LIVE rights-holders; the views (Droits & licence, a contract's
// signatures) list the erased parts apart. « Solo » = one live rights-holder.

type RightsPrisma = Pick<PrismaService, 'workCreator' | 'rightsAgreement' | 'rightsConsent'>;

const AGREEMENT_INCLUDE = {
  consents: { select: { accountId: true, acceptedAt: true } },
  soleOwner: { select: { displayName: true } },
  createdBy: { select: { displayName: true } },
} as const;

/** The terms a consent is given to (what a former co-author's consent is compared against). */
export type RightsTerms = { ownershipModel: RightsOwnershipModel; soleOwnerId: string | null; clauses: unknown; notes: string | null };
export type RightsHolder = { accountId: string; retiredAt: Date | null };

/** The no-agreement defaults: the rights state every co-author contributed under before any agreement was written. */
export const DEFAULT_TERMS: RightsTerms = { ownershipModel: 'equal', soleOwnerId: null, clauses: RIGHTS_DEFAULT_CLAUSES, notes: null };

/**
 * Whether a FORMER co-author must consent to `next` (rulings): when `next` changes the ownership (model or sole owner),
 * the précisions, or withdraws a clause granted by their baseline. The baseline is the last version they accepted, or,
 * if they never accepted one, the no-agreement defaults they contributed under. A change that only grants more needs
 * nothing from them.
 */
export function formerMustConsent(lastAccepted: RightsTerms | undefined, next: RightsTerms): boolean {
  lastAccepted ??= DEFAULT_TERMS;
  const before = lastAccepted.clauses as RightsClauses;
  const after = next.clauses as RightsClauses;
  return (
    lastAccepted.ownershipModel !== next.ownershipModel ||
    lastAccepted.soleOwnerId !== next.soleOwnerId ||
    (lastAccepted.notes ?? null) !== (next.notes ?? null) ||
    RIGHTS_CLAUSES.some((c) => before[c] && !after[c])
  );
}

/**
 * The pure rule. A solo work (one rights-holder) never waits. No agreement → the work is under the defaults: former
 * co-authors never block it (that is their baseline), and the current members must agree on terms, unless there is
 * only one of them (their acceptance is implicit, as for a solo work). With an agreement: every current member without
 * a consent on the latest version, plus every former co-author who must consent to it (`formerMustConsent`) and has not.
 */
export function pendingConsents(
  holders: RightsHolder[],
  latest: (RightsTerms & { consents: { accountId: string }[] }) | null | undefined,
  lastAccepted: Map<string, RightsTerms> = new Map(),
): string[] {
  if (holders.length <= 1) return [];
  if (!latest) {
    const current = holders.filter((h) => !h.retiredAt).map((h) => h.accountId);
    return current.length <= 1 ? [] : current;
  }
  const accepted = new Set(latest.consents.map((c) => c.accountId));
  return holders
    .filter((h) => !accepted.has(h.accountId) && (!h.retiredAt || formerMustConsent(lastAccepted.get(h.accountId), latest)))
    .map((h) => h.accountId);
}

export type RightsState = {
  agreement: Prisma.RightsAgreementGetPayload<{ include: typeof AGREEMENT_INCLUDE }> | null;
  holders: RightsHolder[];
  solo: boolean;
  pending: string[];
  /** Former co-authors whose consent the latest version does NOT need (it only grants more than they accepted). */
  notRequired: string[];
};

/**
 * The rights state of several works in four queries (no N+1): the agreement in force (the LATEST version, append-only),
 * the rights-holders, and each former co-author's last accepted terms. The one rule every consumer reads.
 */
export async function rightsStatusMany(prisma: RightsPrisma, workIds: string[]): Promise<Map<string, RightsState>> {
  const ids = [...new Set(workIds)];
  const out = new Map<string, RightsState>();
  if (!ids.length) return out;
  const [holders, versions] = await Promise.all([
    prisma.workCreator.findMany({ where: { workId: { in: ids }, account: { deletedAt: null } }, select: { workId: true, accountId: true, retiredAt: true } }),
    // ponytail: every version of the page's works, newest first, the first per work kept: versions are few per work.
    prisma.rightsAgreement.findMany({ where: { workId: { in: ids } }, orderBy: [{ workId: 'asc' }, { version: 'desc' }], include: AGREEMENT_INCLUDE }),
  ]);
  const formers = holders.filter((h) => h.retiredAt);
  const consents = formers.length
    ? await prisma.rightsConsent.findMany({
        where: { accountId: { in: formers.map((f) => f.accountId) }, agreement: { workId: { in: ids } } },
        orderBy: { agreementVersion: 'desc' },
        select: { accountId: true, agreement: { select: { workId: true, ownershipModel: true, soleOwnerId: true, clauses: true, notes: true } } },
      })
    : [];
  for (const workId of ids) {
    const h = holders.filter((x) => x.workId === workId).map(({ accountId, retiredAt }) => ({ accountId, retiredAt }));
    const agreement = versions.find((v) => v.workId === workId) ?? null;
    const last = new Map<string, RightsTerms>();
    for (const c of consents) if (c.agreement.workId === workId && !last.has(c.accountId)) last.set(c.accountId, c.agreement);
    const pending = pendingConsents(h, agreement, last);
    const accepted = new Set(agreement?.consents.map((c) => c.accountId));
    const notRequired = agreement && h.length > 1 ? h.filter((x) => x.retiredAt && !accepted.has(x.accountId) && !pending.includes(x.accountId)).map((x) => x.accountId) : [];
    out.set(workId, { agreement, holders: h, solo: h.length <= 1, pending, notRequired });
  }
  return out;
}

export async function rightsStatus(prisma: RightsPrisma, workId: string): Promise<RightsState> {
  return (await rightsStatusMany(prisma, [workId])).get(workId)!;
}

/** True when the group granted `clause`: a solo work decides alone; a shared one needs complete terms granting it (the
 *  defaults when no agreement is needed yet, see pendingConsents). */
export async function rightsAllow(prisma: RightsPrisma, workId: string, clause: RightsClause): Promise<boolean> {
  const s = await rightsStatus(prisma, workId);
  const clauses = (s.agreement?.clauses ?? RIGHTS_DEFAULT_CLAUSES) as RightsClauses;
  return s.solo || (s.pending.length === 0 && !!clauses[clause]);
}

/** The rights base as a publisher contract shows it (PE-4): no notes, no per-member detail. */
export function summarizeRights(s: RightsState | undefined): RightsSummary | null {
  const a = s?.agreement;
  if (!a) return null;
  return { version: a.version, ownershipModel: a.ownershipModel, soleOwnerName: a.soleOwner?.displayName ?? null, clauses: a.clauses as RightsClauses, complete: s.pending.length === 0 };
}

/**
 * THE rule for the platform-side clauses (`promotion`, `espace_editeurs`), like PUBLIC_CONTENT for moderation: a work
 * whose group withdrew the clause (`Work.rightsOptOuts`) is left out. Spread it into a Work `where` (a relation:
 * `work: { ...PUBLIC_CONTENT, ...rightsAllowWhere(c) }`); never a copy of it.
 * - Promotion = every slot where the platform picks works to showcase: home « À la une », the home week trending strip,
 *   the home « Classement » highlight (a home slot, unlike the full classement page), Découvrir « En vogue », the
 *   « Sélection éditeur » picks. The catalog, search and the classement page are publication, not promotion.
 * - Editor space: the talent radar and shortlist, the trends, a talent's works, a proposal's bound title. A signed
 *   contract stays readable to its parties.
 */
export const rightsAllowWhere = (clause: Extract<RightsClause, 'promotion' | 'espace_editeurs'>) => ({ NOT: { rightsOptOuts: { has: clause } } }) as const;

/** The same rule in raw SQL (`alias` = the Work alias). */
export const rightsAllowSql = (alias: string, clause: Extract<RightsClause, 'promotion' | 'espace_editeurs'>) =>
  Prisma.sql`NOT (${clause} = ANY(${Prisma.raw(`${alias}."rightsOptOuts"`)}))`;

/** The clauses a version withdraws, in vocabulary order. */
export const optOutsOf = (clauses: RightsClauses): string[] => RIGHTS_CLAUSES.filter((c) => clauses[c] === false);

/**
 * Keeps `Work.rightsOptOuts` in step, INSIDE the caller's transaction (terms change, consent, a member leaving or
 * removed). The Work row is locked first, so two writers (a terms change and a consent, two last consents) are
 * serialised and each re-reads what the other committed. An opt-out applies at once; a clause granted again waits
 * until the agreement is complete, which then sets the column to exactly its opt-outs. On completion it also lifts the
 * hold on the work's scheduled chapters (the release sweep then puts them online).
 */
export async function syncRightsOptOuts(tx: Prisma.TransactionClient, workId: string): Promise<{ complete: boolean }> {
  // NO KEY UPDATE, not UPDATE: the caller's own inserts (GroupEvent, the agreement, a consent) already hold a KEY SHARE
  // lock on this row through their foreign keys; FOR UPDATE would conflict with the other writer's KEY SHARE and two
  // writers would deadlock. NO KEY UPDATE still excludes every other writer (and the publish gate's FOR SHARE).
  const [work] = await tx.$queryRaw<{ rightsOptOuts: string[] }[]>`SELECT "rightsOptOuts" FROM "Work" WHERE "id" = ${workId}::uuid FOR NO KEY UPDATE`;
  const s = await rightsStatus(tx, workId);
  const complete = !!s.agreement && s.pending.length === 0;
  if (!work || !s.agreement) return { complete };
  const latest = optOutsOf(s.agreement.clauses as RightsClauses);
  const next = complete ? latest : RIGHTS_CLAUSES.filter((c) => work.rightsOptOuts.includes(c) || latest.includes(c));
  if (next.join() !== work.rightsOptOuts.join()) await tx.work.update({ where: { id: workId }, data: { rightsOptOuts: next } });
  if (complete) await tx.chapter.updateMany({ where: { workId, status: 'scheduled', rightsHeldAt: { not: null } }, data: { rightsHeldAt: null } });
  return { complete };
}
