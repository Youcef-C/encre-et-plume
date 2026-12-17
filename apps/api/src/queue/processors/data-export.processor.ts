import { Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import JSZip from 'jszip';
import type { JobProcessor } from '../job-processor';
import type { DataExportJob } from '@encre-et-plume/shared';
import { DATA_EXPORT_ARCHIVE_TTL_DAYS, maskIban, receiptNumberLabel } from '@encre-et-plume/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { MediaService } from '../../media/media.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { EmailService } from '../../email/email.service';

@Injectable()
export class DataExportProcessor implements JobProcessor<DataExportJob> {
  readonly queue = 'data-export' as const;
  readonly concurrency = 2; // archive generation is CPU/memory-bound

  private readonly logger = new Logger(DataExportProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly notifications: NotificationsService,
    private readonly email: EmailService,
  ) {}

  async process(data: DataExportJob, _job: Job): Promise<void> {
    const { accountId, exportId } = data;

    const exportRow = await this.prisma.dataExport.findUnique({
      where: { id: exportId },
      include: { account: true },
    });

    if (!exportRow) {
      this.logger.warn(`DataExport ${exportId} not found, skipping`);
      return;
    }

    const row = exportRow as unknown as Record<string, unknown>;

    // Idempotent: already completed
    if (row['status'] === 'ready') {
      this.logger.debug(`DataExport ${exportId} already ready, idempotent skip`);
      return;
    }

    const account = row['account'] as Record<string, unknown>;

    try {
      // ── Gather (only existing models; future files seam below) ────────────
      const [profile, portfolio, consents, notifications, mediaManifest, supportTickets, events] = await Promise.all([
        this.prisma.profile.findUnique({ where: { accountId } }),
        this.prisma.portfolioItem.findMany({ where: { profile: { accountId } } }),
        this.prisma.consentRecord.findMany({ where: { accountId } }),
        this.prisma.notification.findMany({ where: { recipientId: accountId }, orderBy: { createdAt: 'desc' } }),
        this.prisma.media.findMany({
          where: { ownerId: accountId },
          select: { id: true, kind: true, contentType: true, size: true, width: true, height: true, visibility: true, createdAt: true },
        }),
        // F-21 + AD-14: the person's own tickets with the replies they received; internal notes and staff ids are not theirs
        this.prisma.supportTicket.findMany({
          where: { accountId },
          orderBy: { createdAt: 'desc' },
          select: { id: true, category: true, name: true, email: true, message: true, context: true, status: true, createdAt: true, events: { where: { kind: 'reply' }, orderBy: { createdAt: 'asc' }, select: { body: true, createdAt: true } } },
        }),
        // F-23 B15: an Event with accountId set IS personal data → art. 20 portability. Rows with
        // accountId = null are aggregate-only and belong to nobody, so they are not exportable.
        this.prisma.event.findMany({ where: { accountId }, orderBy: { at: 'desc' } }),
      ]);
      const more = { ...(await this.gatherSinceF14(accountId)), ...(await this.gatherPart2(accountId)) };

      // account.json — never include passwordHash
      const accountData = {
        id: account['id'],
        displayName: account['displayName'],
        email: account['email'],
        role: account['role'],
        verified: account['verified'],
        profileSlug: account['profileSlug'],
        createdAt: account['createdAt'],
        emailVerifiedAt: account['emailVerifiedAt'],
        preferences: account['preferences'],
        birthdate: account['birthdate'], // DR-10: RGPD PII — included here (portability), never public
        // passwordHash intentionally omitted
      };

      const README = [
        'Encre & Plume : export de données personnelles',
        'RGPD art. 20 (portabilité) & art. 17 (effacement)',
        '',
        'Ce fichier contient vos données personnelles au format JSON.',
        '',
        'Fichiers inclus :',
        '  account.json : informations de compte',
        '  profile.json : profil public',
        '  portfolio.json : éléments de portfolio',
        '  consents.json : historique des consentements',
        '  notifications.json : notifications reçues',
        '  media-manifest.json : métadonnées des médias (pas les fichiers bruts)',
        '  support-tickets.json : messages au support',
        '  events.json : évènements de mesure d\'audience associés à votre compte',
        '  comments.json : vos commentaires',
        '  reviews.json : vos avis',
        '  reports.json : vos signalements et leur issue',
        '  follows.json : les profils que vous suivez',
        '  release-follows.json : les œuvres dont vous suivez les sorties',
        '  shortlist.json : votre liste de talents (Espace édition)',
        '  reperees.json : votre liste « À repérer » (Espace édition)',
        '  publisher-house.json : votre maison d\'édition (nom, site, présentation, logo, changement de nom en attente)',
        '  contracts.json : les propositions de contrat dont vous êtes partie, avec leur historique',
        '  subscriptions.json : vos abonnements de soutien (montants, dates)',
        '  donations.json : vos dons (montants, dates, message)',
        '  earnings.json : les revenus reçus, avec votre part en vigueur à la date du gain',
        '  payouts.json : vos versements (période, brut, commission, TVA, net, statut, dates)',
        '  payout-method.json : votre méthode de versement, telle qu\'affichée (4 derniers chiffres de l\'IBAN)',
        '  payments.json : vos paiements (reçus, montants, remboursements) et vos demandes de remboursement',
        '  contest-entries.json : vos participations aux concours',
        '  contest-votes.json : vos votes aux concours',
        '  moderation.json : les décisions de modération sur vos contenus',
        '  sanctions.json : les sanctions sur votre compte (motif, dates, levée)',
        '  appeals.json : vos appels contre ces sanctions, avec votre message et la réponse reçue',
        '  messages.json : vos messages, par conversation (les autres membres par leur nom affiché)',
        '  works.json : les œuvres que vous signez, avec leurs chapitres',
        '  projects.json : les projets dont vous êtes responsable',
        "  action-log.json : votre journal d'activité (connexions, modifications, décisions), avec l'adresse IP et le navigateur des connexions",
        '',
      ].join('\n');

      // ── Build zip ─────────────────────────────────────────────────────────
      const zip = new JSZip();
      zip.file('account.json', JSON.stringify(accountData, null, 2));
      zip.file('profile.json', JSON.stringify(profile, null, 2));
      zip.file('portfolio.json', JSON.stringify(portfolio, null, 2));
      zip.file('consents.json', JSON.stringify(consents, null, 2));
      zip.file('notifications.json', JSON.stringify(notifications, null, 2));
      zip.file('media-manifest.json', JSON.stringify(mediaManifest, null, 2));
      zip.file('support-tickets.json', JSON.stringify(supportTickets, null, 2)); // F-21
      zip.file('events.json', JSON.stringify(events, null, 2)); // F-23
      for (const [file, rows] of Object.entries(more)) zip.file(file, JSON.stringify(rows, null, 2));
      zip.file('README.txt', README);

      const buffer = await zip.generateAsync({ type: 'nodebuffer' });

      // ── Store as private Media ────────────────────────────────────────────
      const { mediaId } = await this.media.createPrivateArchive(accountId, buffer, 'export.zip');

      // ── Update DataExport row ─────────────────────────────────────────────
      const now = new Date();
      const expiresAt = new Date(now.getTime() + DATA_EXPORT_ARCHIVE_TTL_DAYS * 24 * 60 * 60 * 1000);
      await this.prisma.dataExport.update({
        where: { id: exportId },
        data: { status: 'ready', mediaId, readyAt: now, expiresAt },
      });

      // ── Notify (F-5) ─────────────────────────────────────────────────────
      await this.notifications.create({ recipientId: accountId, type: 'system' }).catch((err: unknown) =>
        this.logger.warn(`Notification failed for ${accountId}: ${(err as Error).message}`),
      );

      // ── Email (F-16) ─────────────────────────────────────────────────────
      await this.email.send('data_export_ready', account['email'] as string, {
        displayName: account['displayName'] as string,
      }).catch((err: unknown) =>
        this.logger.warn(`Export-ready email failed for ${accountId}: ${(err as Error).message}`),
      );

      this.logger.log(`DataExport ${exportId} for accountId=${accountId} complete`);
    } catch (err: unknown) {
      // Mark failed so the UI can surface the error; BullMQ retries per queue config
      await this.prisma.dataExport.update({
        where: { id: exportId },
        data: { status: 'failed' },
      });
      throw err; // rethrow so WorkerRunner dead-letters on final attempt
    }
  }

  /**
   * RGPD follow-up (2026-12-14): the personal data that landed after F-14, one file each. Own rows only,
   * and never a third party's identity beyond an id (no staff actor, no other member's revenue share).
   * ponytail: unpaged findMany like the files above; a background job, page it if one account's rows
   * outgrow the worker's memory.
   */
  private async gatherSinceF14(accountId: string): Promise<Record<string, unknown[]>> {
    const p = this.prisma;
    const [comments, reviews, reports, follows, releaseFollows, shortlist, scouted, house, contracts, subscriptions, donations, earnings, entries, votes, moderation, sanctions, appeals, actionLog, payouts, payoutMethod, payments] =
      await Promise.all([
        p.comment.findMany({ where: { authorId: accountId }, orderBy: { createdAt: 'desc' }, select: { id: true, targetType: true, targetId: true, parentId: true, body: true, status: true, createdAt: true } }),
        p.review.findMany({ where: { authorId: accountId }, orderBy: { createdAt: 'desc' }, select: { id: true, workId: true, storyRating: true, artRating: true, text: true, status: true, createdAt: true, updatedAt: true } }),
        // Its own notices and their outcome; not the staff snapshot (another person's name / text) nor the staff note.
        p.report.findMany({ where: { reporterId: accountId }, orderBy: { createdAt: 'desc' }, select: { id: true, targetType: true, targetId: true, reason: true, details: true, status: true, createdAt: true, resolvedAt: true, resolutionAction: true } }),
        p.follow.findMany({ where: { followerId: accountId }, orderBy: { createdAt: 'desc' }, select: { creatorId: true, createdAt: true } }),
        p.releaseFollow.findMany({ where: { accountId }, orderBy: { createdAt: 'desc' }, select: { workId: true, createdAt: true } }),
        // PE-3: the list it keeps as an editor. Being on someone's shortlist is never exposed to the talent.
        p.shortlistEntry.findMany({ where: { editorId: accountId }, orderBy: { addedAt: 'desc' }, select: { talentId: true, addedAt: true } }),
        // Task 24: the works it put in « À repérer » as a publisher (private, never shown to the creators).
        p.scoutedWork.findMany({ where: { editorId: accountId }, orderBy: { addedAt: 'desc' }, select: { workId: true, addedAt: true } }),
        // Task 35: its house as a publisher (« Ma maison »).
        p.publisherHouse.findUnique({ where: { accountId }, select: { name: true, website: true, description: true, logoUrl: true, pendingName: true, pendingNameAt: true } }),
        p.contractProposal.findMany({
          where: { OR: [{ editorId: accountId }, { talentId: accountId }] },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true, editorId: true, talentId: true, houseName: true, scope: true, contractType: true, amountCents: true, royaltyBps: true,
            currency: true, message: true, status: true, createdAt: true, signedAt: true,
            events: { orderBy: { at: 'asc' }, select: { status: true, actorId: true, at: true } },
          },
        }),
        // Money: amounts and dates (card data never reaches us), no provider references.
        p.subscription.findMany({ where: { supporterId: accountId }, orderBy: { createdAt: 'desc' }, select: { id: true, scope: true, scopeId: true, status: true, startedAt: true, currentPeriodEnd: true, createdAt: true, tier: { select: { name: true, priceCents: true } } } }),
        p.donation.findMany({ where: { donorId: accountId }, orderBy: { createdAt: 'desc' }, select: { id: true, scope: true, scopeId: true, amountCents: true, message: true, status: true, paidAt: true, thankedAt: true, createdAt: true } }),
        // Received = it holds a share in the split version the earning was recorded under (never the live split).
        p.earning.findMany({
          where: { split: { shares: { array_contains: [{ accountId }] } } },
          orderBy: { earnedAt: 'desc' },
          select: { id: true, kind: true, scope: true, scopeId: true, amountCents: true, currency: true, earnedAt: true, split: { select: { version: true, shares: true } } },
        }),
        p.contestEntry.findMany({ where: { participantId: accountId }, orderBy: { createdAt: 'desc' }, select: { id: true, contestId: true, workId: true, illustrationId: true, accepted: true, rank: true, scores: true, createdAt: true, contest: { select: { resultsPublishedAt: true } } } }),
        p.contestVote.findMany({ where: { voterId: accountId }, orderBy: { createdAt: 'desc' }, select: { entryId: true, createdAt: true, entry: { select: { contestId: true } } } }),
        // AD-4 / AD-5 decisions about its comments, reviews, credited works and illustrations; the staff actor stays out.
        p.$queryRaw<unknown[]>`
          SELECT m."targetType", m."targetId", m."action", m."note", m."createdAt" FROM "ModerationAction" m
          WHERE (m."targetType" = 'comment' AND m."targetId" IN (SELECT id FROM "Comment" WHERE "authorId" = ${accountId}::uuid))
             OR (m."targetType" = 'review' AND m."targetId" IN (SELECT id FROM "Review" WHERE "authorId" = ${accountId}::uuid))
             OR (m."targetType" = 'work' AND m."targetId" IN (SELECT "workId" FROM "WorkCreator" WHERE "accountId" = ${accountId}::uuid))
             OR (m."targetType" = 'illustration' AND m."targetId" IN (SELECT id FROM "Illustration" WHERE "artistId" = ${accountId}::uuid))
          ORDER BY m."createdAt" DESC`,
        // AD-13: its own sanctions and appeals; the staff who issued, lifted or decided stay out (no actor ids).
        p.sanction.findMany({ where: { userId: accountId }, orderBy: { startsAt: 'desc' }, select: { id: true, type: true, reason: true, sourceContext: true, startsAt: true, endsAt: true, liftedAt: true, liftReason: true, acknowledgedAt: true, createdAt: true } }),
        p.appeal.findMany({ where: { userId: accountId }, orderBy: { createdAt: 'desc' }, select: { id: true, sanctionId: true, message: true, status: true, decisionNote: true, decidedAt: true, previousEndsAt: true, createdAt: true } }),
        // AD-10: what it did (its own rows as the actor), with the ip and browser of its sessions.
        p.userActionLog.findMany({ where: { actorId: accountId }, orderBy: { createdAt: 'desc' }, select: { action: true, targetType: true, targetId: true, metadata: true, ip: true, userAgent: true, createdAt: true } }),
        // MR-6: what it was paid; never the provider references (its bank stays at the provider).
        p.payout.findMany({
          where: { creatorId: accountId },
          orderBy: { requestedAt: 'desc' },
          select: { id: true, periodStart: true, periodEnd: true, grossCents: true, commissionCents: true, vatCents: true, netCents: true, status: true, requestedAt: true, paidAt: true },
        }),
        p.payoutMethod.findUnique({ where: { accountId }, select: { ibanLast4: true, verified: true } }),
        // MR-7: what it paid, the receipts' numbers, what came back, its own requests; no provider reference, no staff id.
        p.payment.findMany({
          where: { payerId: accountId },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true, kind: true, scope: true, scopeId: true, description: true, amountCents: true, currency: true, vatCents: true, refundedCents: true, status: true,
            receiptNumber: true, paidAt: true, createdAt: true,
            refundRequests: { orderBy: { createdAt: 'asc' }, select: { reason: true, details: true, status: true, decisionNote: true, decidedAt: true, createdAt: true } },
          },
        }),
      ]);

    return {
      'comments.json': comments,
      'reviews.json': reviews,
      'reports.json': reports,
      'follows.json': follows,
      'release-follows.json': releaseFollows,
      'shortlist.json': shortlist,
      'reperees.json': scouted,
      'publisher-house.json': house ? [house] : [],
      'contracts.json': contracts,
      'subscriptions.json': subscriptions,
      'donations.json': donations,
      'earnings.json': earnings.map(({ split, ...e }) => ({
        ...e,
        splitVersion: split.version,
        sharePct: (split.shares as { accountId: string; pct: number }[]).find((s) => s.accountId === accountId)?.pct ?? 0,
      })),
      // AD-9: rank and scores are its own only once the results are public.
      'contest-entries.json': entries.map(({ contest, rank, scores, ...e }) => ({
        ...e,
        rank: contest.resultsPublishedAt ? rank : null,
        scores: contest.resultsPublishedAt ? scores : null,
      })),
      'contest-votes.json': votes.map((v) => ({ entryId: v.entryId, contestId: v.entry.contestId, createdAt: v.createdAt })),
      'payouts.json': payouts,
      'payout-method.json': payoutMethod ? [{ ibanMasked: maskIban(payoutMethod.ibanLast4), verified: payoutMethod.verified }] : [],
      'payments.json': payments.map((x) => ({ ...x, receiptNumber: x.receiptNumber ? receiptNumberLabel(x.receiptNumber) : null })),
      'moderation.json': moderation,
      'sanctions.json': sanctions,
      'appeals.json': appeals,
      'action-log.json': actionLog,
    };
  }

  /**
   * RGPD follow-up part 2 (2026-12-14): MC-9 messages, and the works / chapters / projects
   * F-14 names. Same rules: own rows, never a third party beyond a display name, never the staff who acted.
   */
  private async gatherPart2(accountId: string): Promise<Record<string, unknown[]>> {
    const p = this.prisma;
    const [conversations, works, projects] = await Promise.all([
      // Its own messages only (the others' messages are theirs), in every conversation it is in or wrote to
      // (a group it left still holds what it wrote). The other members are reduced to their display names;
      // the public salon's roster (every member of the platform) is not its data and is left out.
      p.conversation.findMany({
        where: { OR: [{ participants: { some: { accountId } } }, { messages: { some: { senderId: accountId } } }] },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true, type: true, name: true, createdAt: true,
          participants: {
            where: { accountId: { not: accountId }, conversation: { type: { not: 'salon' } } },
            select: { account: { select: { displayName: true } } },
          },
          messages: {
            where: { senderId: accountId },
            orderBy: { createdAt: 'asc' },
            select: { id: true, body: true, attachments: true, replyToId: true, editedAt: true, createdAt: true, removedAt: true },
          },
        },
      }),
      // Works it is credited on (a retired credit included: the credit is permanent), with their chapters.
      p.workCreator.findMany({
        where: { accountId },
        orderBy: { work: { createdAt: 'desc' } },
        select: {
          role: true, groupRole: true, sharePct: true, retiredAt: true,
          work: {
            select: {
              id: true, slug: true, title: true, format: true, genre: true, synopsis: true, publishedAt: true, createdAt: true,
              chapters: { orderBy: { number: 'asc' }, select: { id: true, number: true, title: true, status: true, publishAt: true, createdAt: true } },
            },
          },
        },
      }),
      p.project.findMany({
        where: { ownerId: accountId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, slug: true, title: true, kind: true, genre: true, status: true, visibility: true, workId: true, createdAt: true, archivedAt: true, deletedAt: true },
      }),
    ]);

    return {
      // MC-10 × AD-5: its own text stays its data, next to when the editorial staff removed it from the conversation.
      'messages.json': conversations.map(({ participants, messages, ...c }) => ({
        ...c,
        participants: participants.map((x) => x.account.displayName),
        messages: messages.map(({ removedAt, ...m }) =>
          removedAt ? { ...m, removedAt, moderation: `retiré par la modération le ${removedAt.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' })}` } : m,
        ),
      })),
      // A retired credit covers what it took part in: the published chapters and those begun while it was a
      // member, not the drafts the others started after it left (their work in progress, not its data).
      'works.json': works.map((c) =>
        c.retiredAt ? { ...c, work: { ...c.work, chapters: c.work.chapters.filter((ch) => ch.status === 'published' || ch.createdAt < c.retiredAt!) } } : c,
      ),
      'projects.json': projects,
    };
  }
}
