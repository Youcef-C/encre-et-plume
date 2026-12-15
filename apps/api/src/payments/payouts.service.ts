import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  PAYOUTS_FROZEN_MESSAGE,
  PAYOUT_MIN_CENTS,
  isValidIban,
  maskIban,
  nextPayoutDate,
  normalizeIban,
  payoutAvailableBefore,
  payoutBreakdown,
  type PayoutBalance,
  type PayoutMethodResponse,
  type PayoutRow,
  type PayoutsResponse,
  type PayoutVerificationResponse,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RedisService } from '../redis/redis.service';
import { PAYMENT_PROVIDER, type PaymentProvider, webOrigin } from './payment-provider';
import { createPayout, enqueuePayout, inFlight, splitShares, toPayoutRow, unpaidShares } from './payouts';

const PAGE = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The provider calls of a method change (create or add a bank account, retrieve, link: 3 x 2 attempts x 15 s), with room. */
const METHOD_MUTEX_S = 120;
const RETURN_PATH = '/revenus/versements';

/**
 * MR-6 « Versements »: the caller's own balance, history and payout method, and « Retirer maintenant ».
 * Every amount is my share under the split version recorded on each earning (payouts.ts), never the live
 * split. The transfer itself is the `payouts` worker's (queued, idempotent); nothing here calls the provider
 * inside a database transaction.
 */
@Injectable()
export class PayoutsService {
  private readonly logger = new Logger(PayoutsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly redis: RedisService,
  ) {}

  /** GET /payouts/balance */
  async balance(me: string): Promise<PayoutBalance> {
    const [shares, method, inFlight, frozen] = await Promise.all([
      unpaidShares(this.prisma, me),
      this.prisma.payoutMethod.findUnique({ where: { accountId: me }, select: { verified: true } }),
      this.prisma.payout.count({ where: { creatorId: me, status: 'processing' } }),
      this.prisma.payoutFreeze.count({ where: { accountId: me } }),
    ]);
    const before = payoutAvailableBefore();
    // AD-12: an adjustment is available at once (unpaidShares) and paid as it is (no commission on a correction).
    const { revenueCents, adjustmentCents } = splitShares(shares.filter((s) => !!s.adjustmentId || s.earnedAt < before));
    const cents = revenueCents + adjustmentCents;
    const pending = splitShares(shares.filter((s) => !s.adjustmentId && s.earnedAt >= before)).revenueCents;
    const breakdown = payoutBreakdown(revenueCents, adjustmentCents);
    const net = breakdown.netCents; // AD-12: over the minimum yet nothing to pay (createPayout makes none): said, never « disponible »
    return {
      availableCents: cents,
      pendingCents: pending,
      currency: 'eur',
      nextScheduledDate: nextPayoutDate(),
      since: shares[0]?.earnedAt.toISOString() ?? null,
      breakdown,
      minimumCents: PAYOUT_MIN_CENTS,
      // « En attente » is the reason only when the money waiting will bring the balance to the minimum.
      blocked: frozen ? 'frozen' : !method ? 'no_method' : !method.verified ? 'unverified' : inFlight ? 'in_flight' : cents >= PAYOUT_MIN_CENTS ? (net > 0 ? null : 'no_net') : pending > 0 && cents + pending >= PAYOUT_MIN_CENTS ? 'pending' : 'below_minimum',
    };
  }

  /** GET /payouts — newest first, keyset on (requestedAt, id). */
  async history(me: string, q: { cursor?: string }, pageSize = PAGE): Promise<PayoutsResponse> {
    const [at, id] = q.cursor ? q.cursor.split('~') : [];
    const cursorAt = new Date(at);
    if (q.cursor && (Number.isNaN(cursorAt.getTime()) || !UUID.test(id ?? ''))) throw new BadRequestException('Curseur de pagination invalide.');
    const rows = await this.prisma.payout.findMany({
      where: { creatorId: me, ...(q.cursor && { OR: [{ requestedAt: { lt: cursorAt } }, { requestedAt: cursorAt, id: { lt: id } }] }) },
      orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
      take: pageSize + 1,
    });
    const page = rows.slice(0, pageSize);
    const last = page[page.length - 1];
    return { items: page.map(toPayoutRow), nextCursor: rows.length > pageSize ? `${last.requestedAt.toISOString()}~${last.id}` : null };
  }

  /**
   * POST /payouts/withdraw — the whole available balance (earned at least 7 days ago), as confirmed (`amountCents`): a verified method, no
   * payout in flight, at least the minimum. The shares are settled in one transaction, then the transfer is
   * queued; a lost enqueue is picked up by the re-drive sweep.
   */
  async withdraw(me: string, amountCents: number): Promise<PayoutRow> {
    // AD-12: the clear answer; createPayout refuses it again inside the transaction.
    if (await this.prisma.payoutFreeze.count({ where: { accountId: me } })) throw new ForbiddenException(PAYOUTS_FROZEN_MESSAGE);
    const method = await this.prisma.payoutMethod.findUnique({ where: { accountId: me } });
    if (!method) throw new BadRequestException('Ajoutez un IBAN avant de retirer vos gains.');
    if (!method.verified) throw new BadRequestException('Votre méthode de versement est en cours de vérification.');
    // The clear answer; the partial unique index is what actually guards a concurrent second request.
    if (await this.prisma.payout.count({ where: { creatorId: me, status: 'processing' } })) throw inFlight();
    const payout = await this.prisma.$transaction((tx) => createPayout(tx, me, { before: payoutAvailableBefore(), expectCents: amountCents, destinationRef: method.providerRef }));
    if (!payout) throw new BadRequestException(`Le solde minimum pour un retrait est de ${PAYOUT_MIN_CENTS / 100} €.`);
    await enqueuePayout(this.queue, payout.id).catch((e: Error) => this.logger.error(`payout ${payout.id} not queued (the re-drive will): ${e.message}`));
    return toPayoutRow(payout);
  }

  /** GET /payouts/method — the database only: a provider outage never blanks the page, and a read never writes there. */
  async method(me: string): Promise<PayoutMethodResponse> {
    const m = await this.prisma.payoutMethod.findUnique({ where: { accountId: me } });
    return { method: m && { ibanMasked: maskIban(m.ibanLast4), verified: m.verified } };
  }

  /** POST /payouts/method/verification — « Terminer la vérification »: the provider's identity check page, made now. */
  async startVerification(me: string): Promise<PayoutVerificationResponse> {
    const m = await this.prisma.payoutMethod.findUnique({ where: { accountId: me } });
    if (!m?.providerRef) throw new NotFoundException('Ajoutez un IBAN avant de vérifier votre identité.');
    if (m.verified) throw new ConflictException('Votre méthode de versement est déjà vérifiée.');
    let url: string | null;
    try {
      url = await this.provider.payoutAccountLink(m.providerRef, webOrigin() + RETURN_PATH);
    } catch (e) {
      this.logger.error(`verification link for ${me} failed: ${(e as { code?: string }).code ?? (e as Error).name}`);
      throw new BadGatewayException("La vérification n'a pas pu démarrer. Réessayez dans un instant.");
    }
    if (!url) throw new ConflictException('Votre méthode de versement est déjà vérifiée.');
    return { url };
  }

  /**
   * PATCH /payouts/method — the IBAN goes to the provider (its payout account's bank account) and nowhere else:
   * only its last 4 digits are stored. One change at a time per account (Redis mutex, held across the provider
   * calls; no transaction open). A new IBAN may need the provider's check again (`verified` from its answer).
   */
  async saveMethod(me: string, iban: string): Promise<PayoutMethodResponse> {
    const normalized = normalizeIban(iban);
    if (!isValidIban(normalized)) throw new BadRequestException("Cet IBAN n'est pas valide : vérifiez-le.");
    const key = `payout-method:${me}`;
    const token = randomUUID();
    if (!(await this.redis.setNx(key, token, METHOD_MUTEX_S))) throw new ConflictException('Une modification est déjà en cours. Réessayez dans un instant.');
    try {
      const existing = await this.prisma.payoutMethod.findUnique({ where: { accountId: me }, select: { providerRef: true } });
      const saved = await this.provider.savePayoutAccount({ accountId: me, accountRef: existing?.providerRef ?? null, iban: normalized, returnUrl: webOrigin() + RETURN_PATH });
      const data = { ibanLast4: normalized.slice(-4), providerRef: saved.accountRef, verified: saved.verified };
      await this.prisma.payoutMethod.upsert({ where: { accountId: me }, create: { accountId: me, ...data }, update: data });
      return { method: { ibanMasked: maskIban(data.ibanLast4), verified: saved.verified } };
    } finally {
      await this.redis.delIfEquals(key, token);
    }
  }
}
