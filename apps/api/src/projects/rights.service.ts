import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  RIGHTS_CLAUSES,
  RIGHTS_NOTES_MAX,
  RIGHTS_OWNERSHIP_MODELS,
  type RightsAgreementDto,
  type RightsClauses,
  type RightsConsentRequest,
  type RightsLocationResponse,
  type RightsOwnershipModel,
  type RightsResponse,
  type UpdateRightsRequest,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { canManageProject } from './members.service';
import { isMemberOf } from './projects.service';
import { optOutsOf, pendingConsents, rightsStatus } from './rights';

type Agreement = NonNullable<Awaited<ReturnType<typeof rightsStatus>>['agreement']>;

const toDto = (a: Agreement): RightsAgreementDto => ({
  version: a.version,
  ownershipModel: a.ownershipModel,
  soleOwner: a.soleOwnerId ? { accountId: a.soleOwnerId, name: a.soleOwner?.displayName ?? '' } : null,
  clauses: a.clauses as RightsClauses,
  notes: a.notes,
  updatedAt: a.createdAt.toISOString(),
  updatedBy: a.createdBy.displayName,
});

const PROJECT_SELECT = {
  id: true,
  slug: true,
  title: true,
  ownerId: true,
  visibility: true,
  workId: true,
  deletedAt: true,
  work: {
    select: {
      creators: {
        where: { retiredAt: null },
        orderBy: { order: 'asc' as const },
        select: { accountId: true, groupRole: true, account: { select: { displayName: true, avatar: true } } },
      },
    },
  },
} as const;

type Project = {
  id: string;
  title: string;
  ownerId: string;
  visibility: string;
  workId: string;
  deletedAt: Date | null;
  work: { creators: { accountId: string; groupRole: string; account: { displayName: string; avatar: string | null } }[] } | null;
};

/**
 * CS-11 « Droits & licence ». A change of terms writes a NEW version (never an edit) so every consent stays bound to
 * what it accepted; consents are the member's own act, for the version they read. Reads are member-gated, editing is
 * the group leadership's (CS-10 `canManageProject`), consenting is strictly self. Every change lands in the group
 * history (`GroupEvent`) in the same transaction. Exploitation only: credits are never part of it.
 */
@Injectable()
export class RightsService {
  private readonly logger = new Logger(RightsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
  ) {}

  async get(accountId: string, slug: string): Promise<RightsResponse> {
    return this.view(await this.load(accountId, slug), accountId);
  }

  async update(accountId: string, slug: string, dto: UpdateRightsRequest): Promise<RightsResponse> {
    const project = await this.load(accountId, slug);
    if (!canManageProject(project, accountId)) throw new ForbiddenException('Réservé aux responsables de groupe.');
    const members = project.work?.creators ?? [];

    if (!(RIGHTS_OWNERSHIP_MODELS as readonly string[]).includes(dto.ownershipModel)) throw new BadRequestException('Modèle de propriété invalide.');
    const clauses = {} as RightsClauses;
    for (const c of RIGHTS_CLAUSES) {
      if (typeof dto.clauses?.[c] !== 'boolean') throw new BadRequestException('Clauses de licence invalides.');
      clauses[c] = dto.clauses[c];
    }
    if (!clauses.publication) throw new BadRequestException('La publication sur Encre & Plume ne peut pas être retirée.');
    const soleOwnerId = dto.ownershipModel === 'sole' ? (dto.soleOwnerId ?? null) : null;
    if (dto.ownershipModel === 'sole' && !members.some((m) => m.accountId === soleOwnerId)) {
      throw new BadRequestException('La personne propriétaire doit être membre du groupe.');
    }
    const notes = dto.notes?.trim() || null;
    if (notes && notes.length > RIGHTS_NOTES_MAX) throw new BadRequestException(`Les précisions font ${RIGHTS_NOTES_MAX} caractères au plus.`);

    const { agreement: latest } = await rightsStatus(this.prisma, project.workId);
    const same =
      latest &&
      latest.ownershipModel === dto.ownershipModel &&
      latest.soleOwnerId === soleOwnerId &&
      (latest.notes ?? null) === notes &&
      RIGHTS_CLAUSES.every((c) => (latest.clauses as RightsClauses)[c] === clauses[c]);
    if (same) return this.view(project, accountId);

    const version = (latest?.version ?? 0) + 1;
    const ownershipModel = dto.ownershipModel as RightsOwnershipModel;
    let created: { id: string };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        // @@unique([workId, version]): a concurrent edit of the same version loses here instead of forking the history.
        const row = await tx.rightsAgreement.create({
          data: { workId: project.workId, version, ownershipModel, soleOwnerId, clauses, notes, createdById: accountId },
          select: { id: true },
        });
        // The withdrawn clauses every surface filters on: a new opt-out applies at once; a clause granted again
        // stays withdrawn until every member accepted these terms (see consent()). A solo owner decides alone.
        const work = await tx.work.findUnique({ where: { id: project.workId }, select: { rightsOptOuts: true } });
        const kept = new Set([...(members.length > 1 ? (work?.rightsOptOuts ?? []) : []), ...optOutsOf(clauses)]);
        await tx.work.update({ where: { id: project.workId }, data: { rightsOptOuts: RIGHTS_CLAUSES.filter((c) => kept.has(c)) } });
        await tx.groupEvent.create({
          data: {
            projectId: project.id,
            workId: project.workId,
            actorId: accountId,
            kind: 'rights_changed',
            before: latest ? { version: latest.version, ownershipModel: latest.ownershipModel, clauses: latest.clauses as RightsClauses } : undefined,
            after: { version, ownershipModel, clauses },
          },
        });
        return row;
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Les termes viennent de changer : rechargez la page.');
      throw e;
    }
    // ponytail: AD-10 ActionLogService.record('rights_agreement_updated') seam (not built); GroupEvent is the record.

    // F-5: each other current member is asked to consent. Off the request path, best-effort: the terms are committed.
    const actor = await this.prisma.account.findUnique({ where: { id: accountId }, select: { displayName: true } });
    for (const m of members.filter((x) => x.accountId !== accountId)) {
      try {
        await this.queue.enqueue(
          'notifications-fanout',
          'rights-consent',
          {
            recipientId: m.accountId,
            type: 'project_activity',
            refId: created.id, // the agreement: the notification opens « Droits & licence »
            sourceUserId: accountId,
            message: `${actor?.displayName ?? 'Un membre'} propose de nouveaux termes de droits & licence pour « ${project.title} » : votre accord est demandé.`,
          },
          { idempotencyKey: `rights-${created.id}-${m.accountId}` },
        );
      } catch {
        this.logger.warn(`Rights consent request not queued for project ${project.id}`);
      }
    }
    return this.view(project, accountId);
  }

  async consent(accountId: string, slug: string, dto: RightsConsentRequest): Promise<RightsResponse> {
    const project = await this.load(accountId, slug);
    // Consent is the member's own act: the owner is a member by definition, a retired row is not loaded at all.
    if (!(project.work?.creators ?? []).some((c) => c.accountId === accountId)) throw new NotFoundException('Projet introuvable');
    const { agreement } = await rightsStatus(this.prisma, project.workId);
    if (!agreement) throw new ConflictException("Aucun accord n'a encore été proposé.");
    if (agreement.version !== dto.version) throw new ConflictException('Les termes ont changé : relisez-les avant de les accepter.');
    if (agreement.consents.some((c) => c.accountId === accountId)) return this.view(project, accountId);

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.rightsConsent.create({ data: { agreementId: agreement.id, accountId, agreementVersion: agreement.version } });
        // The last consent puts these terms in force: their clauses become exactly the ones the surfaces honour.
        const members = (project.work?.creators ?? []).map((c) => c.accountId);
        if (pendingConsents(members, [...agreement.consents, { accountId }]).length === 0) {
          await tx.work.update({ where: { id: project.workId }, data: { rightsOptOuts: optOutsOf(agreement.clauses as RightsClauses) } });
        }
        await tx.groupEvent.create({
          data: { projectId: project.id, workId: project.workId, actorId: accountId, subjectId: accountId, kind: 'rights_consented', after: { version: agreement.version } },
        });
      });
    } catch (e) {
      // A double click: the first accept stands, the second changes nothing.
      if ((e as { code?: string }).code !== 'P2002') throw e;
    }
    // ponytail: AD-10 ActionLogService.record('rights_consented') seam (not built); GroupEvent is the record.
    return this.view(project, accountId);
  }

  /** The notification deep link: an agreement → its project's slug, for a current member only (else the same 404). */
  async location(accountId: string, agreementId: string): Promise<RightsLocationResponse> {
    const row = await this.prisma.rightsAgreement.findUnique({ where: { id: agreementId }, select: { work: { select: { project: { select: PROJECT_SELECT } } } } });
    const project = row?.work.project as (Project & { slug: string | null }) | null | undefined;
    if (!project?.slug || !isMemberOf(project, accountId)) throw new NotFoundException('Accord introuvable.');
    return { projectSlug: project.slug };
  }

  /** Same 404/403 matrix as the group page: unknown → 404, non-member public → 403, private → 404. */
  private async load(accountId: string, slug: string): Promise<Project> {
    const project = (await this.prisma.project.findUnique({ where: { slug, deletedAt: null }, select: PROJECT_SELECT })) as Project | null;
    if (!project) throw new NotFoundException('Projet introuvable');
    if (!isMemberOf(project, accountId)) {
      if (project.visibility === 'public') throw new ForbiddenException('Réservé aux membres du projet');
      throw new NotFoundException('Projet introuvable');
    }
    return project;
  }

  private async view(project: Project, accountId: string): Promise<RightsResponse> {
    const { agreement, solo, pending } = await rightsStatus(this.prisma, project.workId);
    const at = new Map(agreement?.consents.map((c) => [c.accountId, c.acceptedAt.toISOString()]));
    return {
      agreement: agreement ? toDto(agreement) : null,
      members: (project.work?.creators ?? []).map((c) => ({ accountId: c.accountId, name: c.account.displayName, avatar: c.account.avatar, acceptedAt: at.get(c.accountId) ?? null })),
      solo,
      complete: pending.length === 0,
      viewer: { canEdit: canManageProject(project, accountId), accepted: at.has(accountId) },
    };
  }
}
