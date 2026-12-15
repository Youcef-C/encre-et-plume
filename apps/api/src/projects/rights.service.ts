import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  ANONYMIZED_DISPLAY_NAME,
  RIGHTS_CLAUSES,
  RIGHTS_NOTES_MAX,
  RIGHTS_OWNERSHIP_MODELS,
  RIGHTS_VERSIONS_PAGE,
  type RightsAgreementDto,
  type RightsClauses,
  type RightsConsentRequest,
  type RightsLocationResponse,
  type RightsOwnershipModel,
  type RightsResponse,
  type RightsVersionsResponse,
  type UpdateRightsRequest,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { canManageProject } from './members.service';
import { isMemberOf } from './projects.service';
import { rightsStatus, syncRightsOptOuts, type RightsState } from './rights';

type Agreement = NonNullable<RightsState['agreement']>;
type AgreementDtoSource = Pick<Agreement, 'version' | 'ownershipModel' | 'soleOwnerId' | 'clauses' | 'notes' | 'createdAt'> & {
  soleOwner: { displayName: string } | null;
  createdBy: { displayName: string };
};

const toDto = (a: AgreementDtoSource): RightsAgreementDto => ({
  version: a.version,
  ownershipModel: a.ownershipModel,
  soleOwner: a.soleOwnerId ? { accountId: a.soleOwnerId, name: a.soleOwner?.displayName ?? '' } : null,
  clauses: a.clauses as RightsClauses,
  notes: a.notes,
  updatedAt: a.createdAt.toISOString(),
  updatedBy: a.createdBy.displayName,
});

/** Every rights-holder row who can act (current and former co-authors), an erased account excepted: the gates and the
 *  consent read these; `view` lists the erased ones apart. */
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
        where: { account: { deletedAt: null } },
        orderBy: { order: 'asc' as const },
        select: { accountId: true, groupRole: true, retiredAt: true, account: { select: { displayName: true, avatar: true } } },
      },
    },
  },
} as const;

type Creator = { accountId: string; groupRole: string; retiredAt: Date | null; account: { displayName: string; avatar: string | null } };
type Project = {
  id: string;
  slug: string | null;
  title: string;
  ownerId: string;
  visibility: string;
  workId: string;
  deletedAt: Date | null;
  work: { creators: Creator[] } | null;
};

/** The membership gates read CURRENT members only (a retired row keeps the credit and the rights, never the access). */
const current = (p: Project) => ({ ownerId: p.ownerId, deletedAt: p.deletedAt, work: { creators: (p.work?.creators ?? []).filter((c) => !c.retiredAt) } });
const isFormer = (p: Project, accountId: string) => !isMemberOf(current(p), accountId) && (p.work?.creators ?? []).some((c) => c.accountId === accountId && c.retiredAt);

/**
 * CS-11 « Droits & licence ». A change of terms writes a NEW version (never an edit) so every consent stays bound to
 * what it accepted. Rights-holders are the current members AND the former co-authors (a credited contribution keeps
 * its rights, CPI L113-3): a former co-author reads the agreement and its history, is told of every change, and must
 * consent to one that touches the ownership or the précisions, or withdraws what they had granted. Editing is the
 * group leadership's (CS-10 `canManageProject`); consenting is strictly self. Every change lands in the group history
 * (`GroupEvent`, mirrored into the AD-10 action log by its trigger) and re-syncs `Work.rightsOptOuts`, in the same
 * transaction. Exploitation only: credits are never part of it.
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
    if (!canManageProject(current(project), accountId)) throw new ForbiddenException('Réservé aux responsables de groupe.');
    const holders = project.work?.creators ?? [];

    if (!(RIGHTS_OWNERSHIP_MODELS as readonly string[]).includes(dto.ownershipModel)) throw new BadRequestException('Modèle de propriété invalide.');
    const clauses = {} as RightsClauses;
    for (const c of RIGHTS_CLAUSES) {
      if (typeof dto.clauses?.[c] !== 'boolean') throw new BadRequestException('Clauses de licence invalides.');
      clauses[c] = dto.clauses[c];
    }
    if (!clauses.publication) throw new BadRequestException('La publication sur Encre & Plume ne peut pas être retirée.');
    const soleOwnerId = dto.ownershipModel === 'sole' ? (dto.soleOwnerId ?? null) : null;
    if (dto.ownershipModel === 'sole' && !holders.some((m) => m.accountId === soleOwnerId && !m.retiredAt)) {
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
        await tx.groupEvent.create({
          data: {
            projectId: project.id,
            workId: project.workId,
            actorId: accountId,
            kind: 'rights_changed',
            // What moved, for the group history (the précisions themselves stay on the agreement, never copied).
            before: latest ? { version: latest.version, ownershipModel: latest.ownershipModel, soleOwnerId: latest.soleOwnerId, clauses: latest.clauses as RightsClauses } : undefined,
            after: { version, ownershipModel, soleOwnerId, clauses, notesChanged: (latest?.notes ?? null) !== notes },
          },
        });
        await syncRightsOptOuts(tx, project.workId);
        return row;
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Les termes viennent de changer : rechargez la page.');
      throw e;
    }

    // F-5: every other rights-holder (former co-authors included) is told, through the fan-out queue. Best-effort: the
    // terms are committed. The refId is the agreement: the notification opens « Droits & licence ». A former co-author
    // whose consent these terms do not need (they only add rights to their baseline) is informed, not asked.
    const [actor, { notRequired }] = await Promise.all([
      this.prisma.account.findUnique({ where: { id: accountId }, select: { displayName: true } }),
      rightsStatus(this.prisma, project.workId),
    ]);
    const who = actor?.displayName ?? 'Un membre';
    for (const m of holders.filter((x) => x.accountId !== accountId)) {
      const informed = notRequired.includes(m.accountId);
      try {
        await this.queue.enqueue(
          'notifications-fanout',
          informed ? 'rights-notice' : 'rights-consent',
          {
            recipientId: m.accountId,
            type: 'project_activity',
            refId: created.id,
            sourceUserId: accountId,
            message: informed
              ? `${who} a modifié les droits & licence de « ${project.title} » : ces termes ne font qu'ajouter des droits à ce que vous aviez accepté, votre accord n'est pas nécessaire.`
              : `${who} propose de nouveaux termes de droits & licence pour « ${project.title} » : votre accord est demandé.`,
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
    // Consent is the rights-holder's own act (a current member or a former co-author); load() already let them in.
    if (!(project.work?.creators ?? []).some((c) => c.accountId === accountId)) throw new NotFoundException('Projet introuvable');
    const { agreement } = await rightsStatus(this.prisma, project.workId);
    if (!agreement) throw new ConflictException("Aucun accord n'a encore été proposé.");
    if (agreement.version !== dto.version) throw new ConflictException('Les termes ont changé : relisez-les avant de les accepter.');
    if (agreement.consents.some((c) => c.accountId === accountId)) return this.view(project, accountId);

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.rightsConsent.create({ data: { agreementId: agreement.id, accountId, agreementVersion: agreement.version } });
        await tx.groupEvent.create({
          data: { projectId: project.id, workId: project.workId, actorId: accountId, subjectId: accountId, kind: 'rights_consented', after: { version: agreement.version } },
        });
        await syncRightsOptOuts(tx, project.workId);
      });
    } catch (e) {
      // A double click: the first accept stands, the second changes nothing.
      if ((e as { code?: string }).code !== 'P2002') throw e;
    }
    return this.view(project, accountId);
  }

  /** The append-only version history, newest first, paged: every rights-holder reads it, former co-authors included. */
  async versions(accountId: string, slug: string, before?: number): Promise<RightsVersionsResponse> {
    const project = await this.load(accountId, slug);
    const rows = await this.prisma.rightsAgreement.findMany({
      where: { workId: project.workId, ...(before ? { version: { lt: before } } : {}) },
      orderBy: { version: 'desc' },
      take: RIGHTS_VERSIONS_PAGE + 1,
      include: {
        soleOwner: { select: { displayName: true } },
        createdBy: { select: { displayName: true } },
        consents: { orderBy: { acceptedAt: 'asc' }, select: { acceptedAt: true, account: { select: { displayName: true } } } },
      },
    });
    const page = rows.slice(0, RIGHTS_VERSIONS_PAGE);
    return {
      items: page.map((r) => ({ ...toDto(r), consents: r.consents.map((c) => ({ name: c.account.displayName, acceptedAt: c.acceptedAt.toISOString() })) })),
      nextBefore: rows.length > RIGHTS_VERSIONS_PAGE ? page[page.length - 1].version : null,
    };
  }

  /** The notification deep link: an agreement → its project, for a rights-holder only (else the same 404). */
  async location(accountId: string, agreementId: string): Promise<RightsLocationResponse> {
    const row = await this.prisma.rightsAgreement.findUnique({ where: { id: agreementId }, select: { work: { select: { project: { select: PROJECT_SELECT } } } } });
    const project = row?.work.project as Project | null | undefined;
    if (!project?.slug) throw new NotFoundException('Accord introuvable.');
    const member = isMemberOf(current(project), accountId);
    if (!member && !isFormer(project, accountId)) throw new NotFoundException('Accord introuvable.');
    return { projectSlug: project.slug, member };
  }

  /**
   * Same 404/403 matrix as the group page for an outsider (unknown → 404, public → 403, private → 404). A former
   * co-author is let in on this route only: they keep the rights, not the Studio.
   */
  private async load(accountId: string, slug: string): Promise<Project> {
    const project = (await this.prisma.project.findUnique({ where: { slug, deletedAt: null }, select: PROJECT_SELECT })) as Project | null;
    if (!project) throw new NotFoundException('Projet introuvable');
    if (!isMemberOf(current(project), accountId) && !isFormer(project, accountId)) {
      if (project.visibility === 'public') throw new ForbiddenException('Réservé aux membres du projet');
      throw new NotFoundException('Projet introuvable');
    }
    return project;
  }

  private async view(project: Project, accountId: string): Promise<RightsResponse> {
    const [{ agreement, solo, pending, notRequired }, erased] = await Promise.all([
      rightsStatus(this.prisma, project.workId),
      // CS-11 (owner 2026-12-15): an erased co-author is still a part owner (they worked on it): listed, never asked
      // to consent (a tombstone cannot). The consent set (`rightsStatus`) stays the live rights-holders.
      this.prisma.workCreator.findMany({ where: { workId: project.workId, account: { deletedAt: { not: null } } }, orderBy: { order: 'asc' }, select: { accountId: true, retiredAt: true } }),
    ]);
    const at = new Map(agreement?.consents.map((c) => [c.accountId, c.acceptedAt.toISOString()]));
    const creators = project.work?.creators ?? [];
    // Current members first, then the former co-authors, then the erased ones.
    const ordered = [...creators.filter((c) => !c.retiredAt), ...creators.filter((c) => c.retiredAt)];
    return {
      agreement: agreement ? toDto(agreement) : null,
      members: [
        ...ordered.map((c) => ({
          accountId: c.accountId,
          name: c.account.displayName,
          avatar: c.account.avatar,
          acceptedAt: at.get(c.accountId) ?? null,
          former: !!c.retiredAt,
          required: !notRequired.includes(c.accountId),
        })),
        ...erased.map((c) => ({
          accountId: c.accountId,
          name: ANONYMIZED_DISPLAY_NAME,
          avatar: null,
          acceptedAt: at.get(c.accountId) ?? null,
          former: !!c.retiredAt,
          required: false,
          erased: true,
        })),
      ],
      solo,
      complete: pending.length === 0,
      viewer: { canEdit: canManageProject(current(project), accountId), accepted: at.has(accountId), former: isFormer(project, accountId) },
    };
  }
}
