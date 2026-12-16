import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import {
  SANCTIONS_PAGE_SIZE,
  APPEAL_STATUSES,
  APPEAL_STATUS_LABEL,
  SANCTION_LEVELS,
  SANCTION_LEVEL_LABEL,
  SUSPENSION_DURATIONS,
  type AdminAppealItem,
  type AdminListResponse,
  type AdminSanctionDto,
  type AdminSanctionsResponse,
  type AppealByTokenResponse,
  type AppealDto,
  type AppealStatus,
  type DecideAppealRequest,
  type IssueSanctionRequest,
  type MySanctionsResponse,
  type SanctionDto,
  type SanctionLevel,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { EmailService } from '../email/email.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MessagingGateway } from '../messaging/messaging.gateway';
import { dateRange, oneOf, pageArgs, type AdminListQuery, type AdminListSpec } from '../admin-list/admin-list';
import { BansService } from './bans.service';
import { applyUnban, BAN_TX_OPTIONS } from './ban';
import { appealUrl, verifyAppealToken } from './appeal-token';
import { activeSanction, applyLiftTemporary, applyTemporary, assertMayAct, isActive, setSuspensionFlag, staffRole, syncSuspensionFlag, type SanctionResult } from './sanction';

const frDate = (d: Date) => d.toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Paris' });

type SanctionRow = Prisma.SanctionGetPayload<{ include: { appeal: true } }>;
type AppealRow = NonNullable<SanctionRow['appeal']>;

const toAppeal = (a: AppealRow): AppealDto => ({
  id: a.id,
  status: a.status as AppealStatus,
  message: a.message,
  decisionNote: a.decisionNote,
  decidedAt: a.decidedAt?.toISOString() ?? null,
  createdAt: a.createdAt.toISOString(),
});
const toSanction = (s: SanctionRow): SanctionDto => ({
  id: s.id,
  level: s.type as SanctionLevel,
  reason: s.reason,
  startsAt: s.startsAt.toISOString(),
  endsAt: s.endsAt?.toISOString() ?? null,
  active: isActive(s),
  liftedAt: s.liftedAt?.toISOString() ?? null,
  liftReason: s.liftReason,
  acknowledgedAt: s.acknowledgedAt?.toISOString() ?? null,
  appeal: s.appeal ? toAppeal(s.appeal) : null,
});

/** AD-13: graduated sanctions (warning, suspension; the ban stays in BansService) and the appeal flow. */
export const APPEALS_LIST_SPEC = {
  sorts: ['queue', 'createdAt', 'status', 'userName', 'level'],
  defaultSort: 'queue',
  defaultDir: 'asc',
  filters: ['status', 'level', 'createdFrom', 'createdTo'],
} as const satisfies AdminListSpec<string, string>;
export type AppealsListQuery = AdminListQuery<(typeof APPEALS_LIST_SPEC.sorts)[number], (typeof APPEALS_LIST_SPEC.filters)[number]>;

@Injectable()
export class SanctionsService {
  private readonly logger = new Logger(SanctionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly email: EmailService,
    private readonly bans: BansService,
    private readonly jwt: JwtService,
    private readonly notifications: NotificationsService,
    private readonly gateway: MessagingGateway,
  ) {}

  /** F-5: the in-app notice next to the e-mail. Best-effort (the decision is committed and recorded). */
  async tell(recipientId: string, message: string, refId: string): Promise<void> {
    try {
      await this.notifications.create({ recipientId, type: 'sanction', refId, message });
    } catch (e) {
      this.logger.error(`sanction notification failed: ${(e as Error).message}`);
    }
  }

  // ── staff: issue / lift / history ───────────────────────────────────────────────────────────

  /** POST /admin/users/:id/sanctions. A ban is the AD-6 machinery (admin only); the lower levels are admin or maintainer. */
  async issue(actorId: string, userId: string, dto: IssueSanctionRequest): Promise<void> {
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestException('Indiquez le motif de la sanction.');
    if (dto.level === 'ban') return this.bans.ban(actorId, userId, { ...dto, reason });
    const type = dto.level;
    const result = await this.guardedTemp(userId, () =>
      this.prisma.$transaction((tx) => applyTemporary(tx, this.redis, actorId, userId, { type, reason, durationHours: dto.durationHours, sourceContext: dto.sourceContext, sourceId: dto.sourceId }), BAN_TX_OPTIONS),
    );
    await this.afterTemporary(result, reason);
  }

  /** Runs a transaction that wrote the suspension flag; when it is rejected the flag is made to match the database again. */
  async guardedTemp<T>(userId: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      await syncSuspensionFlag(this.prisma, this.redis, userId);
      throw e;
    }
  }

  /** After a committed warning or suspension (here or from a report decision): tell the person, with the motif and the way to appeal. Best-effort, the decision is committed. */
  async afterTemporary(r: SanctionResult, reason: string): Promise<void> {
    if (r.type === 'suspension') {
      // A socket joined before the suspension must not keep writing (the editor): a re-join comes back read-only.
      try {
        await this.gateway.disconnectUser(r.userId);
      } catch (e) {
        this.logger.error(`suspension socket disconnect failed: ${(e as Error).message}`);
      }
    }
    try {
      const link = appealUrl(this.jwt, r.sanctionId);
      await this.tell(r.userId, r.type === 'warning' ? 'Vous avez reçu un avertissement. Consultez le motif et faites appel si vous contestez.' : `Votre compte est suspendu jusqu'au ${frDate(r.endsAt!)}. Consultez le motif et faites appel si vous contestez.`, r.sanctionId);
      if (r.type === 'warning') await this.email.send('account_warned', r.email, { displayName: r.displayName, reason, appealUrl: link });
      else await this.email.send('account_suspended', r.email, { displayName: r.displayName, reason, until: frDate(r.endsAt!), appealUrl: link });
    } catch (e) {
      this.logger.error(`sanction e-mail failed: ${(e as Error).message}`);
    }
  }

  /** POST /admin/sanctions/:id/lift: early lift with a motif. A ban goes through the AD-6 unban (admin only). */
  async lift(actorId: string, sanctionId: string, reasonIn: string): Promise<void> {
    const reason = reasonIn.trim();
    if (!reason) throw new BadRequestException('Indiquez le motif de la levée.');
    const s = await this.prisma.sanction.findUnique({ where: { id: sanctionId }, select: { type: true, userId: true } });
    if (!s?.userId) throw new NotFoundException('Sanction introuvable.');
    if (s.type === 'ban') return this.bans.unban(actorId, s.userId, { reason });
    const r = await this.guardedTemp(s.userId, () => this.prisma.$transaction((tx) => applyLiftTemporary(tx, this.redis, actorId, sanctionId, reason)));
    await this.tell(s.userId, `Une sanction a été levée : ${SANCTION_LEVEL_LABEL[r.type as SanctionLevel]}.`, sanctionId);
    try {
      await this.email.send('sanction_lifted', r.email, { displayName: r.displayName, level: SANCTION_LEVEL_LABEL[r.type as SanctionLevel], note: reason });
    } catch (e) {
      this.logger.error(`lift e-mail failed: ${(e as Error).message}`);
    }
  }

  /** GET /admin/users/:id/sanctions: the append-only history, newest first (paged). */
  async history(userId: string, cursor?: string): Promise<AdminSanctionsResponse> {
    const all = await this.prisma.sanction.findMany({
      where: { userId },
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: SANCTIONS_PAGE_SIZE + 1,
      include: { appeal: true, actor: { select: { displayName: true } }, liftedBy: { select: { displayName: true } } },
    });
    const rows = all.slice(0, SANCTIONS_PAGE_SIZE);
    return {
      nextCursor: all.length > SANCTIONS_PAGE_SIZE ? rows[rows.length - 1].id : null,
      items: rows.map((s): AdminSanctionDto => ({ ...toSanction(s), actorName: s.actor?.displayName ?? null, liftedByName: s.liftedBy?.displayName ?? null })),
    };
  }

  // ── the sanctioned person ───────────────────────────────────────────────────────────────────

  /** GET /me/sanctions: strictly the caller's own, newest first. */
  async mine(accountId: string, cursor?: string): Promise<MySanctionsResponse> {
    const all = await this.prisma.sanction.findMany({
      where: { userId: accountId },
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: SANCTIONS_PAGE_SIZE + 1,
      include: { appeal: true },
    });
    const rows = all.slice(0, SANCTIONS_PAGE_SIZE);
    return { items: rows.map(toSanction), nextCursor: all.length > SANCTIONS_PAGE_SIZE ? rows[rows.length - 1].id : null };
  }

  /** « J'ai compris »: a warning acknowledged by its owner, once. */
  async acknowledge(accountId: string, sanctionId: string): Promise<void> {
    const { count } = await this.prisma.sanction.updateMany({ where: { id: sanctionId, userId: accountId, type: 'warning', acknowledgedAt: null }, data: { acknowledgedAt: new Date() } });
    if (!count) throw new NotFoundException('Avertissement introuvable.');
  }

  /** POST /me/sanctions/:id/appeal (a session) and POST /appeals (the signed link): one appeal per sanction, while it still restricts. */
  async fileAppeal(sanctionId: string, message: string, ownerId?: string): Promise<AppealDto> {
    const text = message.trim();
    if (!text) throw new BadRequestException('Écrivez votre message.');
    const s = await this.prisma.sanction.findUnique({ where: { id: sanctionId }, include: { appeal: true } });
    if (!s?.userId || (ownerId && s.userId !== ownerId)) throw new NotFoundException('Sanction introuvable.');
    if (!isActive(s)) throw new ConflictException("Cette sanction n'est plus active.");
    if (s.appeal) throw new ConflictException('Un appel a déjà été déposé pour cette sanction.');
    try {
      return toAppeal(await this.prisma.appeal.create({ data: { sanctionId, userId: s.userId, message: text } }));
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Un appel a déjà été déposé pour cette sanction.');
      throw e;
    }
  }

  /** POST /appeals/lookup (token in the body): what the link opens (no session). */
  async byToken(token: string): Promise<AppealByTokenResponse> {
    const s = await this.prisma.sanction.findUnique({ where: { id: verifyAppealToken(this.jwt, token) }, include: { appeal: true } });
    if (!s) throw new NotFoundException('Sanction introuvable.');
    return { sanction: toSanction(s) };
  }

  async fileAppealByToken(token: string, message: string): Promise<AppealDto> {
    return this.fileAppeal(verifyAppealToken(this.jwt, token), message);
  }

  // ── staff: the appeals queue ────────────────────────────────────────────────────────────────

  /** The appeals this staff member may see: never your own; a maintainer sees members' and editors' (no ban, no staff). */
  private async appealWhere(actorId: string, q: AppealsListQuery): Promise<Prisma.AppealWhereInput> {
    const role = await this.prisma.account.findUnique({ where: { id: actorId }, select: { role: true } });
    const status = oneOf(q.filters.status, APPEAL_STATUSES, 'status');
    const level = oneOf(q.filters.level, SANCTION_LEVELS, 'level');
    const created = dateRange(q.filters, 'created');
    const contains = (v: string) => ({ contains: v, mode: 'insensitive' as const });
    const and: Prisma.AppealWhereInput[] = [
      ...(status ? [{ status: { in: status } }] : []),
      ...(level ? [{ sanction: { type: { in: level } } }] : []),
      ...(created ? [{ createdAt: created }] : []),
      ...(q.ids ? [{ id: { in: q.ids } }] : []),
      ...(q.q ? [{ OR: [{ message: contains(q.q) }, { user: { displayName: contains(q.q) } }] }] : []),
    ];
    return {
      // `NOT: { userId }` would also drop an erased person's appeal (userId null: NULL <> x is not true in SQL).
      OR: [{ userId: null }, { userId: { not: actorId } }],
      ...(role?.role === 'admin' ? {} : { sanction: { type: { not: 'ban' } }, user: { role: { in: ['utilisateur', 'editor'] } } }),
      ...(and.length ? { AND: and } : {}),
    };
  }

  /** The admin home's count: pending appeals under the same visibility rule as the list. */
  async pendingAppealCount(actorId: string): Promise<number> {
    const where = await this.appealWhere(actorId, { filters: { status: ['pending'] } } as unknown as AppealsListQuery);
    return this.prisma.appeal.count({ where });
  }

  /** `queue` (the default): pending first, oldest first, then the decided ones, latest decision first. */
  private appealOrder(q: AppealsListQuery): Prisma.AppealOrderByWithRelationInput[] {
    if (q.sort === 'queue') return [{ decidedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'asc' }, { id: 'asc' }];
    const by = q.sort === 'userName' ? { user: { displayName: q.dir } } : q.sort === 'level' ? { sanction: { type: q.dir } } : { [q.sort]: q.dir };
    return [by, { id: 'asc' }];
  }

  /** GET /admin/appeals. A maintainer does not see ban appeals (only an admin decides them). */
  async listAppeals(actorId: string, q: AppealsListQuery): Promise<AdminListResponse<AdminAppealItem>> {
    const where = await this.appealWhere(actorId, q);
    const [rows, total] = await Promise.all([
      this.prisma.appeal.findMany({
        where,
        orderBy: this.appealOrder(q),
        ...pageArgs(q),
        include: { sanction: true, user: { select: { displayName: true } }, decidedBy: { select: { displayName: true } } },
      }),
      this.prisma.appeal.count({ where }),
    ]);
    return {
      items: rows.map((a) => ({
        id: a.id,
        status: a.status as AppealStatus,
        message: a.message,
        createdAt: a.createdAt.toISOString(),
        decisionNote: a.decisionNote,
        decidedAt: a.decidedAt?.toISOString() ?? null,
        decidedByName: a.decidedBy?.displayName ?? null,
        userId: a.userId,
        userName: a.user?.displayName ?? null,
        sanction: { id: a.sanction.id, level: a.sanction.type as SanctionLevel, reason: a.sanction.reason, startsAt: a.sanction.startsAt.toISOString(), endsAt: a.sanction.endsAt?.toISOString() ?? null, active: isActive(a.sanction) },
      })),
      page: q.page,
      size: q.size,
      total,
    };
  }

  async countAppeals(actorId: string, q: AppealsListQuery): Promise<number> {
    return this.prisma.appeal.count({ where: await this.appealWhere(actorId, q) });
  }

  /** CSV rows under the same visibility rules as the list. */
  async exportAppeals(actorId: string, q: AppealsListQuery, skip: number, take: number): Promise<(string | Date | null)[][]> {
    const rows = await this.prisma.appeal.findMany({
      where: await this.appealWhere(actorId, q),
      orderBy: this.appealOrder(q),
      skip,
      take,
      include: { sanction: true, user: { select: { displayName: true } }, decidedBy: { select: { displayName: true } } },
    });
    return rows.map((a) => [
      a.createdAt, a.user?.displayName ?? null, SANCTION_LEVEL_LABEL[a.sanction.type as SanctionLevel], a.sanction.reason,
      APPEAL_STATUS_LABEL[a.status as AppealStatus], a.decidedBy?.displayName ?? null, a.decidedAt, a.decisionNote,
    ]);
  }

  /**
   * PATCH /admin/appeals/:id. The decision is final (the claim is a conditional update on `pending`, so a
   * double submit or a second reviewer gets 409). `reduced` shortens a suspension; `lifted` closes the sanction
   * (a ban through the AD-6 unban, which restores its hidden content). One transaction, Redis flags last.
   */
  async decide(actorId: string, appealId: string, dto: DecideAppealRequest): Promise<void> {
    const note = dto.decisionNote.trim();
    if (!note) throw new BadRequestException('Indiquez la réponse envoyée à la personne.');
    const a = await this.prisma.appeal.findUnique({ where: { id: appealId }, include: { sanction: { include: { user: true } } } });
    const s = a?.sanction;
    if (!a || !s?.user) throw new NotFoundException('Appel introuvable.');
    const userId = s.user.id;
    let touched: Awaited<ReturnType<typeof applyUnban>>['touched'] | null = null;
    let newEndsAt: Date | null = null;

    const run = () =>
      this.prisma.$transaction(async (tx) => {
        const role = await staffRole(tx, actorId);
        assertMayAct({ id: actorId, role }, s.user!);
        if (s.type === 'ban' && role !== 'admin') throw new ForbiddenException('Seul un compte admin décide un appel de bannissement.');
        const claim = await tx.appeal.updateMany({ where: { id: appealId, status: 'pending' }, data: { status: dto.status, decidedById: actorId, decisionNote: note, decidedAt: new Date() } });
        if (!claim.count) throw new ConflictException('Cet appel a déjà reçu une décision.');
        if (isActive(s) === (dto.status === 'closed')) throw new BadRequestException(dto.status === 'closed' ? "Cette sanction est encore active : maintenez-la, réduisez-la ou levez-la." : "Cette sanction a déjà pris fin : classez l'appel.");
        if (dto.status === 'reduced') {
          if (s.type !== 'suspension' || !s.endsAt) throw new BadRequestException('Seule une suspension peut être réduite : maintenez ou levez la sanction.');
          if (!dto.durationHours || !(SUSPENSION_DURATIONS as readonly number[]).includes(dto.durationHours)) throw new BadRequestException('Choisissez la nouvelle durée.');
          newEndsAt = new Date(s.startsAt.getTime() + dto.durationHours * 3_600_000);
          if (newEndsAt >= s.endsAt) throw new BadRequestException('La nouvelle durée doit être plus courte que la suspension en cours : maintenez la sanction.');
          if (newEndsAt <= new Date()) throw new BadRequestException('Cette durée est déjà écoulée : levez la sanction.');
          const moved = await tx.sanction.updateMany({ where: { id: s.id, ...activeSanction(), endsAt: s.endsAt }, data: { endsAt: newEndsAt } });
          if (!moved.count) throw new ConflictException("Cette sanction n'est plus active.");
          await tx.appeal.update({ where: { id: appealId }, data: { previousEndsAt: s.endsAt } });
          await setSuspensionFlag(this.redis, userId, newEndsAt); // last step
        } else if (dto.status === 'lifted') {
          if (s.type === 'ban') touched = (await applyUnban(tx, this.redis, actorId, userId, note)).touched;
          else await applyLiftTemporary(tx, this.redis, actorId, s.id, note);
        }
      }, BAN_TX_OPTIONS);

    await (s.type === 'ban' ? this.bans.guarded(userId, run) : this.guardedTemp(userId, run));
    if (touched) await this.bans.sideEffects(touched, async () => undefined);
    await this.tell(s.user.id, `Votre appel a été examiné : ${APPEAL_STATUS_LABEL[dto.status]}.`, s.id);
    try {
      const outcome = dto.status === 'upheld' ? 'La sanction est maintenue.' : dto.status === 'lifted' ? 'La sanction est levée.' : dto.status === 'closed' ? "La sanction avait déjà pris fin : l'appel est classé sans changement." : `La suspension se termine le ${frDate(newEndsAt!)}.`;
      await this.email.send('appeal_decided', s.user.email, { displayName: s.user.displayName, decision: APPEAL_STATUS_LABEL[dto.status], outcome, note });
    } catch (e) {
      this.logger.error(`appeal e-mail failed: ${(e as Error).message}`); // the decision is committed and recorded
    }
  }
}
