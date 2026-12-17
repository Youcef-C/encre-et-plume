import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type {
  ChangeSubscriptionTierRequest,
  ChangeSubscriptionTierResponse,
  CreateSubscriptionRequest,
  CreateSubscriptionResponse,
  MySubscriptionItem,
  MySubscriptionsResponse,
  SubscriptionDto,
  SupportScope,
  TierChangePreview,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { WAIVER_MESSAGE } from './dto/payments.dto';
import { RedisService } from '../redis/redis.service';
import { AgeGateService } from '../age-gate/age-gate.service';
import { BlocksService } from '../blocks/blocks.service';
import { PAYMENT_PROVIDER, webOrigin, type PaymentProvider, type TierChangeInput } from './payment-provider';
import { PaymentEventsService } from './payment-events.service';
import { assertScopeVisible, resolveSupportScope } from './scope';
import { heldSubscription } from './entitlement';
import { renewLapsedSimulated } from './ledger';
import { ActionLogService } from '../action-log/action-log.service';
import { recordFinanceAudit } from './finance-audit';
import { viewingAs } from '../observability/request-context';

const MONTH_S = 30 * 24 * 3600;
const PAGE = 20;
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002';

const TIER = { select: { id: true, name: true, priceCents: true } } as const;
const OWNED_INCLUDE = { tier: TIER, nextTier: TIER } as const;
const UNREACHABLE = 'Le prestataire de paiement ne répond pas. Réessayez dans un instant.';
/** How long a previewed amount stays the one charged (Stripe's `proration_date` must be recent). */
const PRORATION_WINDOW_S = 15 * 60;
/**
 * A change's mutex outlives the longest section's worst case: an upgrade makes 7 provider calls (preview: 2,
 * change: 5), each up to 2 attempts x 15 s (the client's timeout + 1 retry) ≈ 220 s, plus the database. The
 * release is token-checked, so the long TTL only matters if the process dies holding it.
 */
export const MUTEX_S = 300;
/** One change at a time per subscription; the worker's provider retag (MR-6 carry) takes it too. */
export const subscriptionMutex = (id: string) => `sub-change:${id}`;
const STALE = 'Le montant a changé depuis votre vérification : vérifiez-le à nouveau.';

type Db = Prisma.TransactionClient;
type TierLite = { id: string; name: string; priceCents: number };
type Plan = { kind: 'upgrade' | 'downgrade' | 'keep'; tier: TierLite; title: string };

/** The fake's pending « confirmation requise » for an upgrade, kept until its « paiement simulé » page pays it. */
interface SimulatedUpgrade {
  subscriptionId: string;
  supporterId: string;
  tierId: string;
  amountCents: number;
  /** The state it was priced on: a confirm after any change is refused. */
  fromTierId: string;
  periodEnd: string;
}
const simulatedUpgradeKey = (session: string) => `sim:tier-change:${session}`;

/** Why POST /subscriptions refuses a second subscription beside the one the supporter holds. */
const HELD: Record<string, string> = {
  active: 'Vous soutenez déjà avec un abonnement actif.',
  past_due: 'Le dernier paiement de votre abonnement a échoué : retrouvez-le dans « Mes abonnements ».',
  cancelled: 'Votre abonnement annulé court encore : reprenez-le dans « Mes abonnements ».',
};

interface OwnedRow {
  id: string;
  scope: string;
  scopeId: string;
  tierId: string;
  status: string;
  providerRef: string | null;
  startedAt: Date | null;
  currentPeriodEnd: Date | null;
  cancelledAt: Date | null;
  nextTierId: string | null;
  tier: TierLite;
  nextTier: TierLite | null;
}

/**
 * MR-1 subscribe: a pending row, then the provider's hosted checkout. Activation is the worker's job.
 * MR-4 « Mes abonnements »: the supporter's own list, tier change, cancel and resume. Each goes through
 * the provider first; once it confirmed, the row is written here (so the page reflects it at once). The
 * provider's lifecycle events (renewal, failure, end) are the worker's (ledger.ts).
 */
@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly events: PaymentEventsService,
    private readonly ageGate: AgeGateService,
    private readonly blocks: BlocksService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService, // AD-10: the supporter's tier change, cancel and resume
  ) {}

  async create(accountId: string, dto: CreateSubscriptionRequest, identityDegraded = false): Promise<CreateSubscriptionResponse> {
    const { scope, scopeId, tierId } = dto;
    const tier = await this.prisma.supportTier.findFirst({ where: { id: tierId, scope, scopeId, deletedAt: null } });
    if (!tier) throw new BadRequestException('Ce palier ne fait pas partie de ce soutien.');
    const target = await resolveSupportScope(this.prisma, scope, scopeId);
    if (!target) throw new NotFoundException('Soutien introuvable');
    await assertScopeVisible({ ageGate: this.ageGate, blocks: this.blocks }, target, scope, scopeId, accountId, identityDegraded);
    if (target.ownerId === accountId) throw new ForbiddenException('Vous ne pouvez pas vous soutenir vous-même.');

    const sub = await this.pendingRow(accountId, scope, scopeId, tierId);
    // A reused row's previous checkout is closed BEFORE a new one opens: never two payable pages for one
    // row. Already paid → 409 (the payment is on its way), no new page.
    if (sub.checkoutRef) await this.provider.expireCheckout(sub.checkoutRef).catch((e) => this.providerError(e, sub.id));

    const page = `${webOrigin()}${target.path}`;
    const checkout = await this.provider
      .createSubscriptionCheckout({
        subscriptionId: sub.id,
        tierId,
        amountCents: tier.priceCents,
        label: `${tier.name} (${target.title})`,
        successUrl: `${page}?paiement=ok`,
        cancelUrl: `${page}?paiement=annule`,
      })
      .catch((e) => this.providerError(e, sub.id));

    // Compare-and-swap on the open session: of two concurrent POSTs on one row, the second backs off and
    // closes the page it just opened.
    const swapped = await this.prisma.subscription.updateMany({
      where: { id: sub.id, status: 'pending', checkoutRef: sub.checkoutRef },
      // MR-7: the waiver the supporter gave for THIS checkout (the DTO refuses a request without it).
      data: { checkoutRef: checkout.sessionId, tierId, withdrawalWaivedAt: new Date() },
    });
    if (swapped.count === 0) {
      await this.provider.expireCheckout(checkout.sessionId).catch(() => undefined);
      throw new ConflictException("Une autre page de paiement vient d'être ouverte pour ce soutien.");
    }
    return { subscription: toDto({ ...sub, tierId }), checkoutUrl: checkout.url };
  }

  /**
   * The supporter's one pending row on this scope (an abandoned checkout is reused, never piled up), or
   * a new one. The partial unique index makes the second of two concurrent creates fail: it then reuses
   * the row the first one wrote.
   */
  private async pendingRow(accountId: string, scope: SupportScope, scopeId: string, tierId: string) {
    // MR-4 carry: the fake charges no card, so its due renewal happens here first: the supporter is
    // renewed (and keeps access), never left holding a lapsed row that 409s while access is closed.
    if (this.provider.simulated) await renewLapsedSimulated(this.prisma, { supporterId: accountId, scope, scopeId });
    for (let attempt = 0; ; attempt++) {
      const mine = await this.prisma.subscription.findMany({ where: { supporterId: accountId, scope, scopeId, ...heldSubscription() } });
      // One subscription per scope (also a partial unique index on active): a tier change, a resume or
      // « Mes abonnements », never a second one paying beside it.
      const held = mine.find((s) => s.status !== 'pending');
      if (held) throw new ConflictException(HELD[held.status]);
      if (mine[0]) return mine[0];
      try {
        return await this.prisma.subscription.create({ data: { supporterId: accountId, scope, scopeId, tierId } });
      } catch (e) {
        if (!isUniqueViolation(e) || attempt > 0) throw e;
      }
    }
  }

  /** GET /me/subscriptions — current and past (never an open checkout), newest first. */
  async listMine(accountId: string, cursor?: string): Promise<MySubscriptionsResponse> {
    // The fake charges no card: its due renewals happen here too (and in the renewal job), so the list
    // never shows a running subscription whose next charge is already past.
    // Task 25: never while an admin views the site as the supporter (no money moves on a read).
    if (this.provider.simulated && !viewingAs()) await renewLapsedSimulated(this.prisma, { supporterId: accountId });
    const rows = (await this.prisma.subscription.findMany({
      where: { supporterId: accountId, status: { not: 'pending' } },
      orderBy: { id: 'desc' },
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: OWNED_INCLUDE,
    })) as OwnedRow[];
    return { items: await this.items(this.prisma, rows), nextCursor: rows.length === PAGE ? rows[rows.length - 1].id : null };
  }

  /**
   * GET /subscriptions/:id/tier-change — what the change does, priced, BEFORE the supporter commits (C.
   * conso L221-5): an upgrade's charge now (the provider's own computation at `prorationDate`), or the
   * renewal a downgrade lands on, or the scheduled downgrade it cancels.
   */
  async previewTierChange(accountId: string, id: string, tierId: string, identityDegraded = false): Promise<TierChangePreview> {
    const sub = await this.owned(this.prisma, accountId, id);
    const plan = await this.plan(this.prisma, sub, tierId, accountId, identityDegraded);
    const prorationDate = Math.floor(Date.now() / 1000);
    const { amountDueCents } =
      plan.kind === 'upgrade'
        ? await this.provider.previewTierChange(this.input(sub, plan, prorationDate)).catch((e) => this.providerError(e, sub.id, UNREACHABLE))
        : { amountDueCents: 0 };
    return {
      tier: plan.tier,
      when: plan.kind === 'upgrade' ? 'now' : plan.kind === 'downgrade' ? 'renewal' : 'keep',
      amountDueCents,
      effectiveAt: plan.kind === 'downgrade' ? sub.currentPeriodEnd!.toISOString() : null,
      prorationDate,
    };
  }

  /**
   * PATCH /subscriptions/:id — only a running, renewing subscription, to a live tier of the same scope.
   * The request echoes the preview the supporter saw; any difference (a price edited, a renewal in between)
   * is a 409, so the amount charged is always the amount shown (C. conso L221-5).
   * - Upgrade: the difference for the rest of the paid period is charged now, at the preview's
   *   `prorationDate`. The bank may ask for a confirmation (DSP2): the change then waits for that payment,
   *   whose invoice moves the tier (ledger.ts). With the fake, the charge is sent through the webhook path
   *   and becomes an Earning when applied, like any charge.
   * - Downgrade (controller ruling): at the PERIOD END. Nothing charged nor credited; the row keeps its tier
   *   and perks and records `nextTierId`, which the renewal lands. Choosing the current tier again cancels it.
   * One change at a time per subscription (Redis mutex); the provider is called with no transaction open,
   * the row is then written by a guarded update (compare-and-swap).
   */
  async changeTier(accountId: string, id: string, req: ChangeSubscriptionTierRequest, identityDegraded = false): Promise<ChangeSubscriptionTierResponse> {
    return this.exclusive(accountId, id, async (sub) => {
      if (req.tierId === sub.nextTierId) return { subscription: (await this.items(this.prisma, [sub]))[0], confirmUrl: null };
      const plan = await this.plan(this.prisma, sub, req.tierId, accountId, identityDegraded);
      const now = Math.floor(Date.now() / 1000);
      if (plan.kind === 'upgrade' && (req.prorationDate < now - PRORATION_WINDOW_S || req.prorationDate > now + 60)) {
        throw new ConflictException('Le montant affiché a expiré : vérifiez-le à nouveau.');
      }
      if (plan.tier.priceCents !== req.expectedPriceCents) throw new ConflictException(STALE);
      // MR-7 (C. conso L221-28 13°): an upgrade charged at once opens its perks at once: the same express request and
      // waiver as subscribing, asked before any provider call. A downgrade charges nothing now.
      const waives = plan.kind === 'upgrade' && req.expectedAmountCents > 0;
      if (waives && req.withdrawalWaiver !== true) throw new BadRequestException(WAIVER_MESSAGE);
      const input = this.input(sub, plan, plan.kind === 'upgrade' ? req.prorationDate : now);
      // The amount, recomputed by the provider at the same instant, must be the one shown.
      const { amountDueCents } =
        plan.kind === 'upgrade'
          ? await this.provider.previewTierChange(input).catch((e) => this.providerError(e, sub.id, UNREACHABLE))
          : { amountDueCents: 0 };
      if (amountDueCents !== req.expectedAmountCents) throw new ConflictException(STALE);
      // Recorded with its time once the amount is confirmed, before anything is charged (a stale or failed preview records nothing).
      if (waives) await this.prisma.subscription.updateMany({ where: { id }, data: { withdrawalWaivedAt: new Date() } });

      const outcome = await this.provider.changeSubscriptionTier(input).catch((e) => this.providerError(e, sub.id, UNREACHABLE));
      if (plan.kind !== 'upgrade') {
        const { count } = await this.prisma.subscription.updateMany({
          where: { id, status: 'active', nextTierId: sub.nextTierId },
          data: { nextTierId: plan.kind === 'keep' ? null : plan.tier.id },
        });
        if (count !== 1) this.moved(sub.id, 'tier change scheduled');
        await this.logged(accountId, 'subscription_change', sub);
        return { subscription: (await this.items(this.prisma, [await this.owned(this.prisma, accountId, id)]))[0], confirmUrl: null };
      }
      if (outcome.status === 'requires_confirmation') {
        // Nothing moves until the bank confirmed. The fake keeps what its « paiement simulé » page will pay,
        // and from which state (a later change voids it, as the provider voids its invoice).
        if (this.provider.simulated) {
          const pending: SimulatedUpgrade = {
            subscriptionId: sub.id,
            supporterId: accountId,
            tierId: plan.tier.id,
            amountCents: amountDueCents,
            fromTierId: sub.tierId,
            periodEnd: sub.currentPeriodEnd!.toISOString(),
          };
          await this.redis.set(simulatedUpgradeKey(outcome.sessionId), JSON.stringify(pending), 'EX', 3600);
        }
        return { subscription: (await this.items(this.prisma, [sub]))[0], confirmUrl: outcome.confirmUrl };
      }
      if (this.provider.simulated) await this.simulateUpgradeCharge(sub, plan.tier.id, amountDueCents, randomUUID());
      // The charge's invoice.paid also moves the tier (its metadata names it); whichever lands first, the
      // other finds the row already there: never an error after the money moved. The count says who moved it,
      // and that one logs it (the ledger in its event transaction): one action-log row, never two.
      const moved = await this.prisma.subscription.updateMany({
        where: { id, status: 'active', tierId: sub.tierId },
        data: { tierId: plan.tier.id },
      });
      const after = await this.owned(this.prisma, accountId, id);
      if (moved.count === 0 && after.tierId !== plan.tier.id) this.moved(sub.id, `tier change to ${plan.tier.id} charged`);
      if (moved.count === 1) await this.logged(accountId, 'subscription_change', sub);
      return { subscription: (await this.items(this.prisma, [after]))[0], confirmUrl: null };
    });
  }

  /**
   * POST /subscriptions/:id/cancel — the future only: a running subscription stops renewing and keeps its
   * access until the end of the paid period; a failing one ends now (nothing paid is left to run, and the
   * provider stops retrying the card). Earnings already recorded are untouched, nothing is refunded.
   * AD-12 `staff`: an admin cancels it on the supporter's behalf (motif, idempotency key): the audit row is written in the
   * same transaction as the cancel, and logged as the admin's action, not the supporter's.
   */
  async cancel(accountId: string, id: string, staff?: { adminId: string; reason: string; idempotencyKey: string }): Promise<MySubscriptionItem> {
    return this.exclusive(accountId, id, async (sub) => {
      if (sub.status === 'cancelled') {
        if (staff) throw new ConflictException('Cet abonnement est déjà résilié.');
        return (await this.items(this.prisma, [sub]))[0];
      }
      if (sub.status !== 'active' && sub.status !== 'past_due') throw new ConflictException("Ce soutien n'a pas encore été payé.");
      this.assertLinked(sub);
      if (sub.providerRef) {
        await this.provider
          .cancelSubscription(sub.providerRef, { atPeriodEnd: sub.status === 'active' })
          .catch((e) => this.providerError(e, sub.id, UNREACHABLE));
      }
      // Guarded: still running (the worker may have flipped active / past_due meanwhile: still the supporter's cancel).
      const stop = (db: Db) => db.subscription.updateMany({ where: { id, status: { in: ['active', 'past_due'] } }, data: { status: 'cancelled', cancelledAt: new Date() } });
      const { count } = staff
        ? await this.prisma.$transaction(async (tx) => {
            const res = await stop(tx);
            await recordFinanceAudit(tx, { actorId: staff.adminId, action: 'subscription_cancelled_by_staff', targetType: 'subscription', targetId: id, reason: staff.reason, idempotencyKey: staff.idempotencyKey });
            return res;
          })
        : await stop(this.prisma);
      const after = await this.owned(this.prisma, accountId, id);
      if (count !== 1 && after.status !== 'cancelled') this.moved(sub.id, 'cancelled at the provider');
      if (!staff) await this.logged(accountId, 'subscription_cancel', sub);
      return (await this.items(this.prisma, [after]))[0];
    });
  }

  /**
   * POST /subscriptions/:id/resume — a cancelled subscription renews again while its paid period runs.
   * Gated like subscribing (a revoked work, a block, a deleted creator: the same 404), and never beside
   * another active subscription: that is checked BEFORE the provider renews anything.
   */
  async resume(accountId: string, id: string, identityDegraded = false): Promise<MySubscriptionItem> {
    return this.exclusive(accountId, id, async (sub) => {
      if (sub.status === 'active') return (await this.items(this.prisma, [sub]))[0];
      if (sub.status !== 'cancelled' || !sub.currentPeriodEnd || sub.currentPeriodEnd <= new Date()) {
        throw new ConflictException('Cet abonnement est terminé : abonnez-vous à nouveau depuis la page de soutien.');
      }
      this.assertLinked(sub);
      await this.assertVisible(this.prisma, sub, accountId, identityDegraded);
      const other = await this.prisma.subscription.count({
        where: { supporterId: accountId, scope: sub.scope, scopeId: sub.scopeId, status: 'active', id: { not: id } },
      });
      if (other > 0) throw new ConflictException('Un autre abonnement est déjà actif sur ce soutien.');
      if (sub.providerRef) await this.provider.resumeSubscription(sub.providerRef).catch((e) => this.providerError(e, sub.id, UNREACHABLE));
      let count = 0;
      try {
        ({ count } = await this.prisma.subscription.updateMany({
          where: { id, status: 'cancelled', currentPeriodEnd: { gt: new Date() } },
          data: { status: 'active', cancelledAt: null },
        }));
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
      if (count !== 1) this.moved(sub.id, 'resumed at the provider');
      await this.logged(accountId, 'subscription_resume', sub);
      return (await this.items(this.prisma, [await this.owned(this.prisma, accountId, id)]))[0];
    });
  }

  /**
   * AD-10: a change that happened, on the supported scope (a work, or the creator's account). Never a no-op, nor an
   * upgrade still waiting for the bank's confirmation. Best-effort: record() never rejects.
   */
  private logged(accountId: string, action: 'subscription_cancel' | 'subscription_change' | 'subscription_resume', sub: OwnedRow): Promise<void> {
    return this.actionLog.record({ actorId: accountId, action, targetType: sub.scope === 'project' ? 'work' : 'account', targetId: sub.scopeId });
  }

  /** The provider did something the row could not follow (it moved under us): 409, loud for reconciliation. */
  private moved(subscriptionId: string, what: string): never {
    this.logger.error(`subscription ${subscriptionId} ${what} but its row moved: reconciliation needed`);
    throw new ConflictException('Cet abonnement vient de changer. Rechargez la page.');
  }

  /** What a tier change is: checks shared by the preview and the change. */
  private async plan(db: Db, sub: OwnedRow, tierId: string, accountId: string, identityDegraded: boolean): Promise<Plan> {
    if (sub.status !== 'active' || !sub.currentPeriodEnd || sub.currentPeriodEnd <= new Date()) {
      throw new ConflictException('Seul un abonnement en cours peut changer de palier.');
    }
    this.assertLinked(sub);
    const target = await this.assertVisible(db, sub, accountId, identityDegraded);
    if (tierId === sub.tierId) {
      if (!sub.nextTierId) throw new BadRequestException("C'est déjà votre palier.");
      return { kind: 'keep', tier: sub.tier, title: target.title };
    }
    const tier = await db.supportTier.findFirst({ where: { id: tierId, scope: sub.scope, scopeId: sub.scopeId, deletedAt: null }, select: TIER.select });
    if (!tier) throw new BadRequestException('Ce palier ne fait pas partie de ce soutien.');
    if (tier.priceCents <= sub.tier.priceCents) return { kind: 'downgrade', tier, title: target.title };
    if (sub.nextTierId) {
      throw new ConflictException("Un changement de palier est déjà prévu : gardez d'abord votre palier actuel pour monter de palier.");
    }
    return { kind: 'upgrade', tier, title: target.title };
  }

  private input(sub: OwnedRow, plan: Plan, prorationDate: number): TierChangeInput {
    return {
      providerRef: sub.providerRef ?? '',
      subscriptionId: sub.id,
      tierId: plan.tier.id,
      amountCents: plan.tier.priceCents,
      label: `${plan.tier.name} (${plan.title})`,
      prorate: plan.kind === 'upgrade',
      prorationDate,
      currentAmountCents: sub.tier.priceCents,
      periodEnd: Math.floor(sub.currentPeriodEnd!.getTime() / 1000),
      returnPath: '/mes-abonnements',
    };
  }

  /** The scope still takes support from this viewer (published, 18+ gate, MC-10 blocks, live creator). */
  private async assertVisible(db: Db, sub: { scope: string; scopeId: string }, accountId: string, identityDegraded: boolean) {
    const scope = sub.scope as SupportScope;
    const target = await resolveSupportScope(db, scope, sub.scopeId);
    if (!target) throw new NotFoundException('Soutien introuvable');
    await assertScopeVisible({ ageGate: this.ageGate, blocks: this.blocks }, target, scope, sub.scopeId, accountId, identityDegraded);
    return target;
  }

  /** With a real provider, a row the provider does not know cannot be changed here: fail closed. */
  private assertLinked(sub: OwnedRow): void {
    if (sub.providerRef || this.provider.simulated) return;
    this.logger.error(`subscription ${sub.id} has no provider reference`);
    throw new ConflictException("Cet abonnement n'est pas relié au prestataire de paiement : écrivez-nous pour le modifier.");
  }

  /**
   * One change at a time per subscription: a Redis mutex (token-checked release), so the provider calls run
   * with NO database transaction open (a provider brownout never pins pool connections). The caller's
   * ownership is checked first (someone else's id never touches the mutex: the same 404), and the row is
   * read again once the mutex is held. Redis down → `setNx` is false → 409: changes fail closed.
   */
  private async exclusive<T>(accountId: string, id: string, fn: (sub: OwnedRow) => Promise<T>): Promise<T> {
    await this.owned(this.prisma, accountId, id);
    const key = subscriptionMutex(id);
    const token = randomUUID();
    if (!(await this.redis.setNx(key, token, MUTEX_S))) {
      throw new ConflictException('Une modification de cet abonnement est déjà en cours. Réessayez dans un instant.');
    }
    try {
      return await fn(await this.owned(this.prisma, accountId, id));
    } finally {
      await this.redis.delIfEquals(key, token);
    }
  }

  /** The caller's own subscription; anyone else's answers the same 404 as an unknown id. */
  private async owned(db: Db, accountId: string, id: string): Promise<OwnedRow> {
    const sub = (await db.subscription.findFirst({ where: { id, supporterId: accountId }, include: OWNED_INCLUDE })) as OwnedRow | null;
    if (!sub) throw new NotFoundException('Abonnement introuvable');
    return sub;
  }

  /** Titles, support pages and creator avatars, one query per scope kind. */
  private async items(db: Db, rows: OwnedRow[]): Promise<MySubscriptionItem[]> {
    const ids = (scope: string) => [...new Set(rows.filter((r) => r.scope === scope).map((r) => r.scopeId))];
    const [workIds, accountIds] = [ids('project'), ids('profile')];
    const [works, accounts] = await Promise.all([
      workIds.length ? db.work.findMany({ where: { id: { in: workIds } }, select: { id: true, title: true, slug: true } }) : [],
      accountIds.length
        ? db.account.findMany({ where: { id: { in: accountIds } }, select: { id: true, displayName: true, profileSlug: true, avatar: true } })
        : [],
    ]);
    const page = new Map<string, { title: string; path: string; avatar: string | null }>([
      ...works.map((w) => [w.id, { title: w.title, path: `/soutenir/oeuvre/${w.slug}`, avatar: null }] as const),
      ...accounts.map((a) => [a.id, { title: a.displayName, path: `/soutenir/profil/${a.profileSlug}`, avatar: a.avatar }] as const),
    ]);
    return rows.map((r) => ({
      id: r.id,
      scope: r.scope as SupportScope,
      scopeId: r.scopeId,
      scopeTitle: page.get(r.scopeId)?.title ?? 'Œuvre retirée',
      scopePath: page.get(r.scopeId)?.path ?? null,
      tier: r.tier,
      nextTier: r.nextTier,
      avatar: page.get(r.scopeId)?.avatar ?? null,
      status: r.status as MySubscriptionItem['status'],
      startedAt: r.startedAt?.toISOString() ?? null,
      currentPeriodEnd: r.currentPeriodEnd?.toISOString() ?? null,
      cancelledAt: r.cancelledAt?.toISOString() ?? null,
    }));
  }

  /**
   * The fake's upgrade charge: the `invoice.paid` the provider would send for the difference over the rest
   * of the paid period (tagged with the tier it pays for), pushed signed through the real webhook path (the
   * worker records the Earning). `key` makes it idempotent (a double confirm is one charge).
   */
  private async simulateUpgradeCharge(
    sub: { id: string; tierId: string; providerRef: string | null; currentPeriodEnd: Date | null },
    upgradeTierId: string,
    amount: number,
    key: string,
  ): Promise<void> {
    if (amount <= 0) return;
    const periodEnd = Math.floor(sub.currentPeriodEnd!.getTime() / 1000);
    const now = Math.floor(Date.now() / 1000);
    const payload = JSON.stringify({
      id: `evt_sim_${key}`,
      object: 'event',
      type: 'invoice.paid',
      created: now,
      data: {
        object: {
          id: `in_sim_${key}`,
          object: 'invoice',
          amount_paid: amount,
          currency: 'eur',
          parent: {
            type: 'subscription_details',
            subscription_details: { subscription: sub.providerRef, metadata: { subscriptionId: sub.id, tierId: sub.tierId, upgradeTierId } },
          },
          lines: { data: [{ period: { start: now, end: periodEnd } }] },
        },
      },
    });
    await this.events.ingest(Buffer.from(payload), this.provider.signEvent(payload));
  }

  private providerError(e: unknown, subscriptionId: string, message = "Le paiement n'a pas pu démarrer. Réessayez dans un instant."): never {
    if (e instanceof HttpException) throw e;
    this.logger.error(`provider call failed for subscription ${subscriptionId}: ${(e as Error).message}`);
    throw new BadGatewayException(message);
  }

  /**
   * The « paiement simulé » page's confirm (fake provider only, so never with a real key nor in
   * production), for the row's CURRENT checkout session only (a replaced page cannot pay). Builds the
   * `invoice.paid` the provider would send and pushes it, signed, through the real webhook path: the
   * activation and the earning then happen exactly as they would with Stripe.
   */
  async paySimulated(accountId: string, sessionId: string): Promise<void> {
    if (!this.provider.simulated) throw new NotFoundException();
    // MR-4: the confirmation the fake's bank asked for an upgrade (« confirmation requise »).
    const upgrade = await this.redis.get(simulatedUpgradeKey(sessionId));
    if (upgrade) {
      const p = JSON.parse(upgrade) as SimulatedUpgrade;
      if (p.supporterId !== accountId) throw new NotFoundException('Paiement introuvable ou expiré.');
      const sub = await this.prisma.subscription.findFirst({ where: { id: p.subscriptionId, supporterId: accountId } });
      // Valid only for the state it was priced on: any later change voids it (as the provider voids its invoice).
      const unchanged =
        sub?.status === 'active' && sub.tierId === p.fromTierId && sub.nextTierId === null && sub.currentPeriodEnd?.toISOString() === p.periodEnd;
      if (!sub || !unchanged) {
        await this.redis.del(simulatedUpgradeKey(sessionId));
        throw new ConflictException("Ce paiement n'est plus valable : votre abonnement a changé depuis.");
      }
      await this.simulateUpgradeCharge(sub, p.tierId, p.amountCents, sessionId);
      await this.redis.del(simulatedUpgradeKey(sessionId));
      return;
    }
    const sub = await this.prisma.subscription.findFirst({
      where: { checkoutRef: sessionId, supporterId: accountId },
      include: { tier: { select: { priceCents: true } } },
    });
    if (!sub) throw new NotFoundException('Paiement introuvable ou expiré.');
    if (sub.status !== 'pending') throw new ConflictException('Ce paiement a déjà été effectué.');

    const now = Math.floor(Date.now() / 1000);
    const payload = JSON.stringify({
      id: `evt_sim_${randomUUID()}`,
      object: 'event',
      type: 'invoice.paid',
      created: now,
      data: {
        object: {
          id: `in_sim_${randomUUID()}`,
          object: 'invoice',
          amount_paid: sub.tier.priceCents,
          currency: 'eur',
          parent: {
            type: 'subscription_details',
            subscription_details: { subscription: `sub_sim_${sub.id}`, metadata: { subscriptionId: sub.id, tierId: sub.tierId } },
          },
          lines: { data: [{ period: { start: now, end: now + MONTH_S } }] },
        },
      },
    });
    await this.events.ingest(Buffer.from(payload), this.provider.signEvent(payload));
  }
}

function toDto(s: {
  id: string;
  scope: string;
  scopeId: string;
  tierId: string;
  status: string;
  startedAt: Date | null;
  currentPeriodEnd: Date | null;
}): SubscriptionDto {
  return {
    id: s.id,
    scope: s.scope as SupportScope,
    scopeId: s.scopeId,
    tierId: s.tierId,
    status: s.status as SubscriptionDto['status'],
    startedAt: s.startedAt?.toISOString() ?? null,
    currentPeriodEnd: s.currentPeriodEnd?.toISOString() ?? null,
  };
}
