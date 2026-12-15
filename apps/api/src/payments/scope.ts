import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isWork18Plus, type SupportScope } from '@encre-et-plume/shared';
import type { AgeGateService } from '../age-gate/age-gate.service';
import type { BlocksService } from '../blocks/blocks.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

/** PrismaService and a transaction client both fit. */
type ScopeDb = Pick<Prisma.TransactionClient, 'work' | 'account'>;

export interface SupportTarget {
  /** Who may edit the tiers and receives the support notice. null = nobody (a work with no project). */
  ownerId: string | null;
  /** The work title or the creator's name (support page header, checkout label, notification). */
  title: string;
  /** The web support page of this scope. */
  path: string;
  /** An 18+ work: the DR-10 age gate applies. */
  is18plus: boolean;
  /** The work's slug (project scope): the key of its cached page. */
  workSlug?: string;
}

/**
 * `project` → a PUBLISHED Work (owner = its Project's owner; a project-less seeded work has none, so it
 * offers no tiers); `profile` → a live Account (F-14 tombstones excluded). Unknown and non-public answer
 * the same null (→ the same 404).
 */
export async function resolveSupportScope(db: ScopeDb, scope: SupportScope | string, scopeId: string): Promise<SupportTarget | null> {
  if (scope === 'project') {
    const work = await db.work.findFirst({
      where: { id: scopeId, ...PUBLIC_CONTENT }, // AD-4: a revoked work takes no new support
      select: { slug: true, title: true, audienceRating: true, project: { select: { ownerId: true } } },
    });
    return (
      work && {
        ownerId: work.project?.ownerId ?? null,
        title: work.title,
        path: `/soutenir/oeuvre/${work.slug}`,
        is18plus: isWork18Plus(work.audienceRating),
        workSlug: work.slug,
      }
    );
  }
  const account = await db.account.findFirst({
    where: { id: scopeId, deletedAt: null },
    select: { displayName: true, profileSlug: true },
  });
  return account && { ownerId: scopeId, title: account.displayName, path: `/soutenir/profil/${account.profileSlug}`, is18plus: false };
}

/**
 * Constraints « Visibility gates » for a viewer reading or subscribing to a scope, through the existing
 * helpers: the DR-10 age gate (degraded identity → 503) and MC-10 blocks between the viewer and the
 * creator(s), which answer the same 404 as an unknown scope.
 */
export async function assertScopeVisible(
  deps: { ageGate: AgeGateService; blocks: BlocksService },
  target: SupportTarget,
  scope: SupportScope,
  scopeId: string,
  viewerId: string | undefined,
  identityDegraded = false,
): Promise<void> {
  if (target.is18plus) await deps.ageGate.assertMayView18Plus(viewerId, identityDegraded);
  if (!viewerId) return;
  const hidden = await deps.blocks.hiddenContent(viewerId);
  if (hidden && (scope === 'project' ? hidden.workIds.has(scopeId) : hidden.accountIds.has(scopeId))) {
    throw new NotFoundException('Soutien introuvable');
  }
}
