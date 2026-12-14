import type { Prisma } from '@prisma/client';
import type { SupportScope } from '@encre-et-plume/shared';

/** PrismaService and a transaction client both fit. */
type ScopeDb = Pick<Prisma.TransactionClient, 'work' | 'account'>;

export interface SupportTarget {
  /** Who may edit the tiers and receives the support notice. null = nobody (a work with no project). */
  ownerId: string | null;
  /** The work title or the creator's name (support page header, checkout label, notification). */
  title: string;
  /** The web support page of this scope. */
  path: string;
}

/**
 * `project` → the Work (owner = its Project's owner; a project-less seeded work has none, so it offers
 * no tiers); `profile` → the Account itself.
 */
export async function resolveSupportScope(db: ScopeDb, scope: SupportScope | string, scopeId: string): Promise<SupportTarget | null> {
  if (scope === 'project') {
    const work = await db.work.findUnique({
      where: { id: scopeId },
      select: { slug: true, title: true, project: { select: { ownerId: true } } },
    });
    return work && { ownerId: work.project?.ownerId ?? null, title: work.title, path: `/soutenir/oeuvre/${work.slug}` };
  }
  const account = await db.account.findFirst({
    where: { id: scopeId, deletedAt: null },
    select: { displayName: true, profileSlug: true },
  });
  return account && { ownerId: scopeId, title: account.displayName, path: `/soutenir/profil/${account.profileSlug}` };
}
