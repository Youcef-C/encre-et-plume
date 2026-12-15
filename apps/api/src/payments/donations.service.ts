import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  CreateDonationRequest,
  CreateDonationResponse,
  DonationItem,
  DonationsResponse,
  SupportScope,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AgeGateService } from '../age-gate/age-gate.service';
import { BlocksService } from '../blocks/blocks.service';
import { MessagesService } from '../messaging/messages.service';
import { RedisService } from '../redis/redis.service';
import { PAYMENT_PROVIDER, webOrigin, type PaymentProvider } from './payment-provider';
import { PaymentEventsService } from './payment-events.service';
import { assertScopeVisible, resolveSupportScope } from './scope';

const PAGE = 20;
/** Each attempt opens a provider checkout: 10 an hour per donor is plenty for a person, little for a script. */
const RL_LIMIT = 10;
const RL_WINDOW_SECS = 3600;

/**
 * The first instant of the current calendar month.
 * ponytail: UTC, so the « ce mois » window is off by Paris's 1–2 h at a month's edge; switch to a
 * Europe/Paris boundary if a creator ever notices.
 */
export function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

interface DonationRow {
  id: string;
  donorId: string;
  scope: string;
  scopeId: string;
  amountCents: number;
  message: string | null;
  paidAt: Date | null;
  thankedAt: Date | null;
  donor: { id: string; displayName: string; profileSlug: string; avatar: string | null; deletedAt: Date | null };
}

const DONOR = { select: { id: true, displayName: true, profileSlug: true, avatar: true, deletedAt: true } } as const;

/**
 * MR-3 « Soutien libre » and the creator's « Dons » tab. A donation is a one-off payment through the MR-1
 * seam: a pending row, the provider's hosted checkout, then the webhook → queue → worker transaction marks
 * it paid and records its Earning against the split version in force when it was paid (ledger.ts).
 */
@Injectable()
export class DonationsService {
  private readonly logger = new Logger(DonationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly events: PaymentEventsService,
    private readonly ageGate: AgeGateService,
    private readonly blocks: BlocksService,
    private readonly messages: MessagesService,
    private readonly redis: RedisService,
  ) {}

  async create(accountId: string, dto: CreateDonationRequest, identityDegraded = false): Promise<CreateDonationResponse> {
    const { scope, scopeId, amountCents } = dto;
    const target = await resolveSupportScope(this.prisma, scope, scopeId);
    // A work with no project has nobody to receive the money: the same 404 as an unknown scope.
    if (!target?.ownerId) throw new NotFoundException('Soutien introuvable');
    await assertScopeVisible({ ageGate: this.ageGate, blocks: this.blocks }, target, scope, scopeId, accountId, identityDegraded);
    if (target.ownerId === accountId) throw new ForbiddenException('Vous ne pouvez pas vous soutenir vous-même.');
    await this.rateLimit(accountId);

    const donation = await this.prisma.donation.create({
      data: { donorId: accountId, scope, scopeId, amountCents, message: dto.message?.trim() || null },
    });
    const page = `${webOrigin()}${target.path}`;
    const checkout = await this.provider
      .createDonationCheckout({
        donationId: donation.id,
        amountCents,
        label: `Soutien libre (${target.title})`,
        successUrl: `${page}?don=ok`,
        cancelUrl: `${page}?don=annule`,
      })
      .catch(async (e: unknown) => {
        // ponytail: abandoned checkouts stay pending (never listed, never counted); Stripe's
        // checkout.session.expired marks them failed, the fake leaves them.
        await this.prisma.donation.update({ where: { id: donation.id }, data: { status: 'failed' } });
        if (e instanceof HttpException) throw e;
        this.logger.error(`checkout failed for donation ${donation.id}: ${(e as Error).message}`);
        throw new BadGatewayException("Le paiement n'a pas pu démarrer. Réessayez dans un instant.");
      });
    await this.prisma.donation.update({ where: { id: donation.id }, data: { checkoutRef: checkout.sessionId } });
    return { donation: { id: donation.id, status: 'pending', amountCents }, checkoutUrl: checkout.url };
  }

  /** The owner's paid donations (every scope they own, or the one asked for) + this month's figures. */
  async list(viewerId: string, q: { scope?: SupportScope; id?: string; cursor?: string }): Promise<DonationsResponse> {
    const owned = await this.ownedScopes(viewerId);
    const scopes = q.scope ? owned.scopes.filter((s) => s.scope === q.scope && s.scopeId === q.id) : owned.scopes;
    if (scopes.length === 0) throw new ForbiddenException('Seule la personne propriétaire voit les dons reçus.');
    const where = { status: 'paid', OR: scopes };

    const [agg, rows, hidden] = await Promise.all([
      this.prisma.donation.aggregate({
        where: { ...where, paidAt: { gte: monthStart() } },
        _sum: { amountCents: true },
        _count: { _all: true },
        _avg: { amountCents: true },
        _max: { amountCents: true },
      }),
      this.prisma.donation.findMany({
        where,
        orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
        take: PAGE,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
        include: { donor: DONOR },
      }) as unknown as Promise<DonationRow[]>,
      this.blocks.hiddenAuthorIds(viewerId),
    ]);

    return {
      stats: {
        thisMonthTotalCents: agg._sum.amountCents ?? 0,
        count: agg._count._all,
        averageCents: Math.round(agg._avg.amountCents ?? 0),
        largestCents: agg._max.amountCents ?? 0,
      },
      items: rows.map((r) => toItem(r, owned.titles, hidden)),
      nextCursor: rows.length === PAGE ? rows[rows.length - 1].id : null,
    };
  }

  /**
   * « Remercier »: the thanks go to the donor as an MC-9 direct message (their DM policy and blocks
   * apply), once per donation. The claim on thankedAt comes first, so two clicks never send twice; a
   * message that cannot be sent releases it.
   */
  async thank(ownerId: string, id: string, text: string): Promise<DonationItem> {
    const body = text.trim();
    if (!body) throw new BadRequestException('Écrivez votre message de remerciement.');
    const donation = (await this.prisma.donation.findFirst({ where: { id, status: 'paid' }, include: { donor: DONOR } })) as DonationRow | null;
    const owned = await this.ownedScopes(ownerId);
    // Unknown, unpaid and someone else's donation answer the same 404.
    if (!donation || !owned.scopes.some((s) => s.scope === donation.scope && s.scopeId === donation.scopeId)) {
      throw new NotFoundException('Don introuvable');
    }
    const already = () => new ConflictException('Ce don a déjà été remercié.');
    if (donation.thankedAt) throw already();

    const thankedAt = new Date();
    const claimed = await this.prisma.donation.updateMany({ where: { id, thankedAt: null }, data: { thankedAt } });
    if (claimed.count === 0) throw already();
    try {
      const conversation = await this.messages.createConversation(ownerId, { participantId: donation.donorId });
      await this.messages.sendMessage(ownerId, conversation.id, { body });
    } catch (e) {
      await this.prisma.donation.updateMany({ where: { id, thankedAt }, data: { thankedAt: null } });
      throw e;
    }
    return toItem({ ...donation, thankedAt }, owned.titles, await this.blocks.hiddenAuthorIds(ownerId));
  }

  /**
   * The « paiement simulé » confirm for a donation session (fake provider only). Builds the
   * `checkout.session.completed` the provider would send and pushes it, signed, through the real webhook
   * path. `false` when the session is not one of this donor's donations (it may be a subscription's).
   */
  async paySimulated(accountId: string, sessionId: string): Promise<boolean> {
    if (!this.provider.simulated) throw new NotFoundException();
    const donation = await this.prisma.donation.findFirst({ where: { checkoutRef: sessionId, donorId: accountId } });
    if (!donation) return false;
    if (donation.status !== 'pending') throw new ConflictException('Ce paiement a déjà été effectué.');
    const payload = JSON.stringify({
      id: `evt_sim_${randomUUID()}`,
      object: 'event',
      type: 'checkout.session.completed',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: sessionId,
          object: 'checkout.session',
          mode: 'payment',
          payment_status: 'paid',
          amount_total: donation.amountCents,
          currency: 'eur',
          client_reference_id: donation.id,
          metadata: { donationId: donation.id },
          payment_intent: `pi_sim_${randomUUID()}`,
        },
      },
    });
    await this.events.ingest(Buffer.from(payload), this.provider.signEvent(payload));
    return true;
  }

  // Same shape as CommentsController.rateLimit (fail-closed, the e2e escape hatch never in production).
  private async rateLimit(accountId: string): Promise<void> {
    if (process.env['DISABLE_RATE_LIMIT'] === 'true' && process.env['NODE_ENV'] !== 'production') return;
    const key = `rl:donation:${accountId}`;
    let count: number;
    try {
      count = await this.redis.incrOrThrow(key);
    } catch {
      throw new HttpException('Service temporairement indisponible. Réessayez plus tard.', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (count === 1) await this.redis.expire(key, RL_WINDOW_SECS);
    if (count > RL_LIMIT) throw new HttpException('Trop de tentatives de don. Réessayez dans un moment.', HttpStatus.TOO_MANY_REQUESTS);
  }

  /** The viewer's profile and every work whose project they own (bounded by what one creator owns). */
  private async ownedScopes(accountId: string) {
    const works = await this.prisma.work.findMany({ where: { project: { ownerId: accountId } }, select: { id: true, title: true } });
    return {
      scopes: [{ scope: 'profile', scopeId: accountId }, ...works.map((w) => ({ scope: 'project', scopeId: w.id }))],
      titles: new Map(works.map((w) => [w.id, w.title])),
    };
  }
}

/** A deleted account, or a donor hidden from the owner (MC-10 block either way, or muted): « Anonyme ». */
function toItem(r: DonationRow, titles: Map<string, string>, hidden: Set<string>): DonationItem {
  const shown = !r.donor.deletedAt && !hidden.has(r.donorId);
  return {
    id: r.id,
    scope: r.scope as SupportScope,
    scopeId: r.scopeId,
    scopeTitle: r.scope === 'project' ? (titles.get(r.scopeId) ?? null) : null,
    amountCents: r.amountCents,
    message: shown ? r.message : null,
    paidAt: (r.paidAt ?? new Date(0)).toISOString(),
    thankedAt: r.thankedAt?.toISOString() ?? null,
    donor: shown ? { id: r.donor.id, displayName: r.donor.displayName, slug: r.donor.profileSlug, avatar: r.donor.avatar } : null,
  };
}
