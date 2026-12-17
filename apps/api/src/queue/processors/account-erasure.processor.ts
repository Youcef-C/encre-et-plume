import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { Job } from 'bullmq';
import * as bcrypt from 'bcryptjs';
import type { JobProcessor } from '../job-processor';
import type { AccountErasureJob } from '@encre-et-plume/shared';
import { ANONYMIZED_DISPLAY_NAME } from '@encre-et-plume/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { MediaService } from '../../media/media.service';
import { QueueService } from '../queue.service';
import { PAYMENT_PROVIDER, type PaymentProvider } from '../../payments/payment-provider';
import { CHECKOUT_EXPIRE_JOB, SUBSCRIPTION_CANCEL_JOB, SUPPORT_SELECT, tellSupporters } from '../../payments/stop-supports';
import { ProjectDeletionService } from '../../projects/project-deletion.service';
import { deleteSoleProjects } from '../../projects/project-purge';
import { redistributeShare, snapshotSplit } from '../../payments/ledger';
import { createPayout, enqueuePayout } from '../../payments/payouts';
import { EmailService } from '../../email/email.service';
import { denyEmail } from '../../accounts/email-denylist';
import { voidContractsOfErasedTalent, voidNotice } from '../../editeur/contract-void';
import { syncRightsOptOuts } from '../../projects/rights';
import { joinOutcomeMessage, lockGroup, rightsConsentNotice, settleJoinRequests } from '../../projects/members.service';

const BCRYPT_ROUNDS = 10;

/** MR-4 seam: a live subscription the erasure stops, cancelled at the provider (same queue, by job name). */
interface SubscriptionCancelJob {
  providerRef: string;
}
/** …and an open checkout of the erased account, expired (a subscription's names its row: it may get paid meanwhile). */
interface CheckoutExpireJob {
  sessionId: string;
  subscriptionId?: string;
  /** CS-16 reuses the job for a deleted project's open checkouts: nobody was erased there. */
  reason?: 'project_deleted';
}
const LIVE = ['active', 'past_due'];
// ponytail: ~4 h of exponential retries, then the dead-letter queue (kept for inspection).
const RETRY = { attempts: 10, backoffMs: 30_000 };
/**
 * The erasure transaction's limits, deliberate (Prisma's default is 5 s): it waits on row locks (the « last
 * live member » FOR UPDATE, MR-4) held by a membership change, and runs some sixty statements. Tripping either
 * is safe (the transaction rolls back, the job retries), so the limits only bound how long one attempt may
 * hold a pooled connection. maxWait: a connection from the pool.
 */
const ERASURE_TX = { maxWait: 10_000, timeout: 60_000 };

@Injectable()
export class AccountErasureProcessor implements JobProcessor<AccountErasureJob> {
  readonly queue = 'account-erasure' as const;
  readonly concurrency = 1; // serialise erasures; one at a time is fine

  private readonly logger = new Logger(AccountErasureProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly deletion: ProjectDeletionService,
    private readonly queues: QueueService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly email: EmailService,
  ) {}

  async process(data: AccountErasureJob | SubscriptionCancelJob | CheckoutExpireJob, job: Job): Promise<void> {
    if (job?.name === SUBSCRIPTION_CANCEL_JOB) {
      // Now, not at the period end: nobody is left to use the access, or to earn. A failure (the provider is
      // down) rejects, so the queue retries it; idempotent at the provider.
      return this.provider.cancelSubscription((data as SubscriptionCancelJob).providerRef, { atPeriodEnd: false });
    }
    if (job?.name === CHECKOUT_EXPIRE_JOB) return this.expireCheckout(data as CheckoutExpireJob);
    const { accountId } = data as AccountErasureJob;

    const account = await this.prisma.account.findUnique({ where: { id: accountId } });

    // Idempotent: account missing or already tombstoned
    if (!account) {
      this.logger.debug(`AccountErasure: account ${accountId} not found, idempotent skip`);
      return;
    }

    const row = account as unknown as Record<string, unknown>;
    if (row['displayName'] === ANONYMIZED_DISPLAY_NAME) {
      this.logger.debug(`AccountErasure: account ${accountId} already tombstoned, idempotent skip`);
      // A retry after commit (queueing or a settle failed): the join requests of the works it left are settled again
      // (idempotent: only pending ones move), and the marked subscriptions still get their provider cancels.
      const left = await this.prisma.workCreator.findMany({ where: { accountId, retiredAt: { not: null } }, select: { workId: true } });
      await this.settleJoins(left.map((w) => w.workId));
      await this.afterCommit(accountId);
      return;
    }

    // F-14 « sole-owned unpublished projects are deleted », through the CS-16 delete + purge (same guards).
    // Before the tombstone: a failure throws, and the retry redoes it (the idempotent skip is on the name).
    // Before the media step: the attachments of a deleted project chat are unreferenced by then.
    await deleteSoleProjects(this.prisma, this.media, this.deletion, accountId);

    // ── Best-effort S3 first (outside transaction) ────────────────────────
    // Personal kinds only: the work media (chapter pages, assets, covers, illustrations...) stay, owned by
    // the tombstone, because co-creators' chapters and kept publications serve them; so do the attachments
    // its messages still reference (PERSONAL_MEDIA_KINDS, personalMediaWhere).
    await this.media.deletePersonalMedia(accountId).catch((err: unknown) =>
      this.logger.warn(`S3 cleanup failed for ${accountId}: ${(err as Error).message}`),
    );

    // ── MR-4 seam: nothing keeps charging once the account is gone ────────
    // Its open checkouts are expired (queued here: the account is locked, none can open, and a failure
    // before the tombstone re-runs all of this). What stops renewing is decided INSIDE the transaction,
    // under row locks (step 8), and its provider cancels are queued after commit (queueCancels).
    const [openSubs, openDons] = await Promise.all([
      this.prisma.subscription.findMany({ where: { supporterId: accountId, status: 'pending', checkoutRef: { not: null } }, select: { id: true, checkoutRef: true } }),
      this.prisma.donation.findMany({ where: { donorId: accountId, status: 'pending', checkoutRef: { not: null } }, select: { id: true, checkoutRef: true } }),
    ]);
    for (const sub of openSubs) {
      await this.queues.enqueue<CheckoutExpireJob>('account-erasure', CHECKOUT_EXPIRE_JOB, { sessionId: sub.checkoutRef!, subscriptionId: sub.id }, { idempotencyKey: `erasure-expire-${sub.id}`, ...RETRY });
    }
    for (const don of openDons) {
      await this.queues.enqueue<CheckoutExpireJob>('account-erasure', CHECKOUT_EXPIRE_JOB, { sessionId: don.checkoutRef! }, { idempotencyKey: `erasure-expire-${don.id}`, ...RETRY });
    }

    // ── Randomised bcrypt hash for tombstone (frees original credential) ──
    const randomPassword = randomBytes(32).toString('base64url');
    const tombstoneHash = await bcrypt.hash(randomPassword, BCRYPT_ROUNDS);

    // ── ACID transaction: FK-by-FK erasure ───────────────────────────────
    // Order (child → parent, keeping ConsentRecord and tombstoning Account):
    //   DataExport → PortfolioItem → Profile → Notifications → Media rows →
    //   EmailVerificationToken → PasswordResetToken → tombstone Account
    //
    // FK checklist — every Account relation in schema.prisma is handled:
    // ✓ DataExport (accountId, required) — deleteMany
    // ✓ PortfolioItem (profileId → Profile → accountId) — deleteMany (child of Profile)
    // ✓ Profile (accountId, 1-1) — deleteMany
    // ✓ Notification received (recipientId, required) — deleteMany (purge)
    // ✓ Notification sent (sourceUserId, nullable) — updateMany sourceUserId=null (anonymize)
    // ✓ Media (ownerId, required) — personal kinds deleteMany (S3 done above); work kinds KEPT on the tombstone
    // ✓ EmailVerificationToken (accountId) — deleteMany
    // ✓ PasswordResetToken (accountId) — deleteMany
    // ✓ NotificationPreference (accountId, required) — deleteMany (F-15)
    // ✓ SupportTicket (accountId, nullable) — deleteMany (F-21)
    // ✓ Event (accountId, nullable) — updateMany accountId=null (anonymize) (F-23)
    // ✓ ConsentRecord (accountId) — KEPT (legal proof)
    // ✓ UserActionLog (AD-10, actorId) — KEPT, actorId + ip + userAgent nulled (step 8)
    // ✓ ArticleEvent (AD-8, actorId) — KEPT, actorId nulled (step 8)
    // ✓ Payout (MR-6, creatorId) — KEPT (accounting), a final one made for the balance (step 8)
    // ✓ PayoutMethod (MR-6, accountId) — DELETED (bank details) (step 8)
    // ✓ Payment / Refund (MR-7, payerId / actorId) — KEPT (accounting); a staff refund's actor nulled (step 8)
    // ✓ RefundRequest (MR-7, requesterId / decidedById) — KEPT, its free text erased; a staff decision's actor nulled (step 8)
    // ✓ FinanceAudit / BalanceAdjustment / PayoutFreeze (AD-12) — KEPT; where it acted as admin, its id nulled (step 8);
    //   adjustments and a freeze ABOUT it stay (its balance's record; a freeze holds the money owed to the tombstone)
    // ✓ ContractProposal / ContractEvent (PE-4, editorId/talentId/actorId) — KEPT (contract + billing record;
    //   the tombstoned Account keeps the FKs valid, and the API serves the party name anonymised)
    // ✓ ContractSignature / RightsAgreement / RightsConsent (CS-11) — KEPT (who signed or accepted which terms is the
    //   record the rest of the group and a publisher contract rely on; tied to the tombstone, names served anonymised)
    // ✓ Account — TOMBSTONE (keep row so ConsentRecord FK is valid; free email+slug for re-signup)
    // ✓ BannedEmail (owner 2026-12-15) — KEPT: a banned account's address (keyed hash only) stays refused at sign-up
    // ✓ RGPD follow-up 2026-12-14: the models that landed after F-14 — decision table at step 8 below.

    let voided: { id: string; editorId: string; title: string | null }[] = [];
    let leftWorks: string[] = []; // MC-3: works it left as a member, whose join requests are settled after commit
    await this.prisma.$transaction(async (tx) => {
      const p = tx as typeof this.prisma;
      // A single lock wait is bounded well inside the 60 s (transaction-scoped: PgBouncer-safe). Tripped: the
      // transaction rolls back and the job retries.
      await p.$executeRaw`SET LOCAL lock_timeout = '20s'`;

      // 1. DataExport — drop FK to Media before deleting Media
      await p.dataExport.deleteMany({ where: { accountId } });

      // 2. PortfolioItem — children of Profile
      await p.portfolioItem.deleteMany({ where: { profile: { accountId } } });

      // 3. Profile
      await p.profile.deleteMany({ where: { accountId } });

      // 4. Notifications: delete received (purge); sent ones keep their slot in the other person's inbox,
      //    anonymised. The stored text bakes the sender's name (« X vous a fait un don de 5 € », « X a
      //    laissé un avis… », replies, contracts, invitations, CS-16): it goes too, and the web falls back
      //    to the per-type label with no name (notificationLabel → « Quelqu'un … »).
      await p.notification.deleteMany({ where: { recipientId: accountId } });
      await p.notification.updateMany({
        where: { sourceUserId: accountId },
        data: { sourceUserId: null, message: null },
      });

      // 5. Personal Media rows (S3 bytes already deleted above). Work media and referenced attachments stay.
      await p.media.deleteMany({ where: await this.media.personalMediaWhere(accountId) });

      // 6. NotificationPreference (F-15)
      await (p as never as { notificationPreference: { deleteMany: (q: unknown) => Promise<unknown> } })
        .notificationPreference.deleteMany({ where: { accountId } });

      // 6b. SupportTicket (F-21) — delete outright, with its AD-14 thread (replies and notes are about the person: FK cascade)
      await p.supportTicket.deleteMany({ where: { accountId } });

      // 6c. Event (F-23 B16) — ANONYMISE, never delete. The rows are aggregate audience data;
      // deleting them would silently rewrite past visit/read/signup totals, and the person is
      // already unidentifiable once accountId is null (the daily salt killed the visitorId link).
      await p.event.updateMany({ where: { accountId }, data: { accountId: null } });

      // 7. Tokens and credentials (F-18: the TOTP secret, and a pending new e-mail address)
      await p.emailVerificationToken.deleteMany({ where: { accountId } });
      await p.passwordResetToken.deleteMany({ where: { accountId } });
      await p.twoFactorCredential.deleteMany({ where: { accountId } });
      await p.emailChangeToken.deleteMany({ where: { accountId } });

      // 8. RGPD follow-up (2026-12-14): personal data that landed after F-14. Model → action → reason.
      //    Rule of thumb: what others or the law rely on is KEPT and dissociated (actor null, the
      //    tombstone id, the personal free text erased); a personal relation with no remaining purpose
      //    is DELETED; money and credits are never touched (CLAUDE.md « never rewrites the past »).

      // Comment (PUB-2) → KEEP, body erased. Reads already drop a tombstoned author's comments; the row
      //   stays because others' replies hang off it (parentId CASCADE would delete them) and reports /
      //   moderation audit point at it. The body is the person's free text with no remaining purpose.
      // CommentHeart → KEEP. Feeds the denormalised Comment.heartCount on other people's comments; tied
      //   to the tombstone id it identifies nobody, deleting it would rewrite those counts.
      await p.comment.updateMany({ where: { authorId: accountId }, data: { body: '' } });
      // Review (PUB-3) → KEEP, authorName tombstoned, text erased. Same reasons (reads and rating
      //   aggregates already exclude a tombstoned author; reports / moderation audit point at it).
      await p.review.updateMany({ where: { authorId: accountId }, data: { authorName: ANONYMIZED_DISPLAY_NAME, text: '' } });
      // Illustration.artistName (DR-5), ProjectCall.authorName (MC-4) → denormalised copies of the
      //   display name follow the tombstone. The credit (artistId) is KEPT: droit de paternité, CPI L121-1.
      await p.illustration.updateMany({ where: { artistId: accountId }, data: { artistName: ANONYMIZED_DISPLAY_NAME } });
      await p.projectCall.updateMany({ where: { authorId: accountId }, data: { authorName: ANONYMIZED_DISPLAY_NAME } });

      // Report it filed (PUB-6) → KEEP, reporter dissociated, details erased. The report is about someone
      //   else's content and the moderation record outlives the reporter (DSA art. 16-17); its free text
      //   is its own. Staff still judge the target itself.
      await p.report.updateMany({ where: { reporterId: accountId }, data: { reporterId: null, details: null } });
      // Report ABOUT its content (AD-2 staff snapshot) → KEEP, the snapshot loses its name, its old
      //   profile path and the excerpt of its (now erased) comment / review. A work's snapshot lists up to
      //   two credited names: only its own is replaced. One statement, keyed by its content.
      // ponytail: array_replace on ', ' — a display name that itself contains ', ' is left as is.
      const name = row['displayName'] as string;
      await p.$executeRaw`
        UPDATE "Report" SET
          "targetOwnerName" = CASE
            WHEN "targetType" = 'work' THEN array_to_string(array_replace(string_to_array("targetOwnerName", ', '), ${name}, ${ANONYMIZED_DISPLAY_NAME}), ', ')
            WHEN "targetType" = 'profile' THEN "targetOwnerName"
            ELSE ${ANONYMIZED_DISPLAY_NAME} END,
          "targetTitle" = CASE "targetType"
            WHEN 'profile' THEN ${ANONYMIZED_DISPLAY_NAME}
            WHEN 'comment' THEN NULL
            WHEN 'review' THEN NULL
            ELSE "targetTitle" END,
          "targetPath" = CASE WHEN "targetType" = 'profile' THEN NULL ELSE "targetPath" END
        WHERE ("targetType" = 'profile' AND "targetId" = ${accountId}::uuid)
           OR ("targetType" = 'comment' AND "targetId" IN (SELECT id FROM "Comment" WHERE "authorId" = ${accountId}::uuid))
           OR ("targetType" = 'review' AND "targetId" IN (SELECT id FROM "Review" WHERE "authorId" = ${accountId}::uuid))
           OR ("targetType" = 'work' AND "targetId" IN (SELECT "workId" FROM "WorkCreator" WHERE "accountId" = ${accountId}::uuid))
           OR ("targetType" = 'illustration' AND "targetId" IN (SELECT id FROM "Illustration" WHERE "artistId" = ${accountId}::uuid))`;

      // Audit rows where it ACTED (staff) → KEEP, actor id set null: the record of what happened stays,
      //   append-only, without the person. ModerationAction.actorWasStaff keeps the staff lock without it.
      //   Decisions ABOUT its content (ModerationAction by staff) are untouched: the moderation record.
      await p.report.updateMany({ where: { resolvedById: accountId }, data: { resolvedById: null } });
      await p.reportAction.updateMany({ where: { actorId: accountId }, data: { actorId: null } });
      await p.moderationAction.updateMany({ where: { actorId: accountId }, data: { actorId: null } });
      // AD-13: the sanction and appeal record outlives the staff member who issued, lifted or decided it.
      await p.sanction.updateMany({ where: { actorId: accountId }, data: { actorId: null } });
      await p.sanction.updateMany({ where: { liftedById: accountId }, data: { liftedById: null } });
      await p.appeal.updateMany({ where: { decidedById: accountId }, data: { decidedById: null } });
      // Its own appeal text is free text with no remaining purpose (like a report's details): erased, the ruling stays.
      await p.appeal.updateMany({ where: { userId: accountId }, data: { message: '' } });
      await p.comment.updateMany({ where: { moderatedById: accountId }, data: { moderatedById: null } });
      await p.review.updateMany({ where: { moderatedById: accountId }, data: { moderatedById: null } });
      await p.roleChangeAudit.updateMany({ where: { changedBy: accountId }, data: { changedBy: null } });
      // AD-8: the article trail it acted in, same rule (its title snapshot is the article's, not personal data).
      await p.articleEvent.updateMany({ where: { actorId: accountId }, data: { actorId: null } });
      await p.editorVerificationRequest.updateMany({ where: { decidedById: accountId }, data: { decidedById: null } });

      // Follow (PUB-4), both directions → DELETE. A personal relation with no remaining purpose; follower
      //   lists and counts already ignore a tombstone.
      await p.follow.deleteMany({ where: { OR: [{ followerId: accountId }, { creatorId: accountId }] } });
      // ReleaseFollow (DR-15) → DELETE. A personal subscription to release notices.
      await p.releaseFollow.deleteMany({ where: { accountId } });
      // ShortlistEntry (PE-3), both directions → DELETE. Its own private list as an editor; as a talent,
      //   data about it on an editor's list it can no longer be contacted from.
      await p.shortlistEntry.deleteMany({ where: { OR: [{ editorId: accountId }, { talentId: accountId }] } });
      // ScoutedWork (Task 24) → DELETE. Its own private « À repérer » list as a publisher.
      await p.scoutedWork.deleteMany({ where: { editorId: accountId } });

      // ContestVote (PUB-7) → DELETE. A personal choice; tallies already exclude a tombstoned voter.
      await p.contestVote.deleteMany({ where: { voterId: accountId } });
      // ContestEntry → KEEP, running contests included (owner 2026-12-15): a co-created entry is the group's too, and a
      //   sole author's stays like their published work; reads serve the person as « Utilisateur supprimé ». A remaining
      //   live co-author may withdraw it until the results are out, staff may disqualify it (AD-9).

      // Donation (MR-3) → KEEP amount, status and dates (accounting: Code de commerce L123-22, 10 years);
      //   the message is personal free text and goes.
      await p.donation.updateMany({ where: { donorId: accountId }, data: { message: null } });
      // Payment, Refund (MR-7) → KEEP whole (accounting, same retention: receipts, what went back to whom), naming the
      //   tombstone id. RefundRequest → KEEP (the reason and the staff's decision are the refund's record), its own
      //   free text erased like an appeal's. Where it ACTED as staff (AD-12: decided a request, started a refund) →
      //   actor nulled, like every other audit row.
      await p.refundRequest.updateMany({ where: { requesterId: accountId }, data: { details: null } });
      // An issued receipt or credit note NEVER changes, its own or the ones others hold for its page (« Don : <name> »):
      //   a pièce justificative kept 10 years (C. com. L123-22), a legal obligation the erasure does not reach (RGPD art.
      //   17(3)(b)); the payer already holds the e-mailed copy. Receipts name no payer.
      await p.refundRequest.updateMany({ where: { decidedById: accountId }, data: { decidedById: null } });
      await p.refund.updateMany({ where: { actorId: accountId }, data: { actorId: null } });
      // AD-12: its admin financial actions, adjustments and freezes → KEPT, its id nulled (same rule).
      await p.financeAudit.updateMany({ where: { actorId: accountId }, data: { actorId: null } });
      await p.balanceAdjustment.updateMany({ where: { adminId: accountId }, data: { adminId: null } });
      await p.payoutFreeze.updateMany({ where: { frozenById: accountId }, data: { frozenById: null } });
      // Subscription (MR-1) → KEEP (accounting); the live ones that would keep charging stop renewing now:
      //   those it pays, those others pay to its own page, and those on the works it was the LAST live member
      //   of (live: not retired, not itself erased; nobody is left there to earn, the money would accrue to a
      //   tombstone). Amounts, tier and periods untouched; a later provider end event finds them cancelled.
      //   « Last live member » is decided under lock: the works it is a live member of, and every credit on
      //   them, FOR UPDATE. A member joining is a WorkCreator INSERT, whose FK takes FOR KEY SHARE on its Work:
      //   it waits for this commit; a former member returning is an UPDATE of its own WorkCreator row (no
      //   parent lock), locked here too. One committed before the lock is seen by the re-check below.
      //   ponytail: a membership change that locks a credit and then inserts a Work child may deadlock with
      //   this; Postgres aborts one side and the erasure job retries.
      //   The projects it owns are locked FIRST (they may pass to a remaining member, below): Project, then Work,
      //   the order every writer uses (CS-11 revoke, the publish path).
      const owned = await p.$queryRaw<{ id: string; workId: string }[]>`
        SELECT id, "workId" FROM "Project" WHERE "ownerId" = ${accountId}::uuid ORDER BY id FOR UPDATE`;
      await p.$queryRaw`
        SELECT w.id FROM "Work" w
        JOIN "WorkCreator" wc ON wc."workId" = w.id
        WHERE w.id IN (SELECT "workId" FROM "WorkCreator" WHERE "accountId" = ${accountId}::uuid AND "retiredAt" IS NULL)
        ORDER BY w.id, wc.id
        FOR UPDATE`;
      const orphaned = await p.workCreator.findMany({
        where: { accountId, retiredAt: null, work: { creators: { none: { accountId: { not: accountId }, retiredAt: null, account: { deletedAt: null } } } } },
        select: { workId: true },
      });
      await p.subscription.updateMany({
        where: {
          status: { in: LIVE },
          OR: [{ supporterId: accountId }, { scope: 'profile', scopeId: accountId }, { scope: 'project', scopeId: { in: orphaned.map((w) => w.workId) } }],
        },
        // The durable mark: their provider cancels are queued from it after commit, and again on a retry.
        data: { status: 'cancelled', cancelledAt: new Date(), cancelledByErasure: accountId },
      });
      // WorkCreator on the works that KEEP live members (ruling, MR-6) → RETIRED, never deleted (the credit
      //   stays: droit de paternité, CPI L121-1); its share goes to the remaining live members pro rata, in a
      //   new split version marked 'account_erased', so no future revenue accrues to the tombstone; the group's
      //   append-only history records the departure and every share it moved. What was earned before keeps its
      //   recorded version. Under the same locks as the decision above.
      const retiring = await p.workCreator.findMany({
        where: { accountId, retiredAt: null, workId: { notIn: orphaned.map((w) => w.workId) } },
        select: { id: true, workId: true, groupRole: true, permissions: true, sharePct: true },
      });
      for (const row of retiring) await retireErasedMember(p, accountId, row);
      leftWorks = retiring.map((r) => r.workId);
      // Project (CS-10, ruling fix round 1) → a project it OWNS whose work keeps live members passes to the earliest
      //   joined live co-leader, else the earliest joined live member, who becomes its leader; the group history
      //   records it. The erased person acted (its own erasure): not a unilateral demotion. A project with no live
      //   member left keeps its owner (today's behaviour).
      const kept = new Set(retiring.map((r) => r.workId));
      for (const project of owned) if (kept.has(project.workId)) await handOverProject(p, accountId, project);
      // Earning, RevenueSplit → KEEP untouched: accounting retention (L123-22) and
      //   « revenue is attributed when EARNED » — payouts settle against the recorded split version,
      //   which names the tombstone id.
      // Money owed to it (ruling, MR-6): a final payout of its whole unpaid balance to its payout account, the
      //   last 7 days' « en attente » included (it cannot come back for it; a transfer the provider refuses for
      //   funds not available yet retries, then the re-drive), when it has a verified one and none in flight
      //   (queued after commit, idempotent like any payout).
      //   A remainder it cannot be paid (under the minimum, or no payout account) stays recorded as owed to
      //   the tombstone: its unpaid shares, for ERASED_BALANCE_HOLD_MONTHS; then the daily `erased-balance-forfeit`
      //   job moves it to the platform (owner 2026-12-15, payments/erased-balance.ts). PayoutMethod → DELETE (the IBAN's last 4 digits and the provider
      //   account: bank details, no purpose left; the payout keeps its destination). Payout / PayoutItem →
      //   KEEP (accounting retention, L123-22), naming the tombstone id only.
      //   AD-12: payouts frozen by an admin → no final payout either: the balance stays owed to the tombstone, the
      //   freeze (kept) tells the staff why.
      const method = await p.payoutMethod.findUnique({ where: { accountId } });
      const frozen = await p.payoutFreeze.count({ where: { accountId } });
      if (method?.verified && !frozen && !(await p.payout.count({ where: { creatorId: accountId, status: 'processing' } }))) {
        await createPayout(p, accountId, { destinationRef: method.providerRef });
      }
      await p.payoutMethod.deleteMany({ where: { accountId } });
      // ContractProposal / ContractEvent (PE-4) → KEEP untouched (see the checklist above).

      // AD-10: its action log, same rule (KEEP, actor nulled), and the ip + browser of its sessions go with it.
      //   Rows where it is only the target (an admin's decision about it) are the admin's record: untouched.
      //   Last of the steps: the group events above are mirrored into this log by a trigger, in its name.
      await p.userActionLog.updateMany({ where: { actorId: accountId }, data: { actorId: null, ip: null, userAgent: null } });

      // RGPD follow-up part 2 (2026-12-14). Model → action → reason.
      // Sanction (AD-6) about it → KEEP whole: the moderation audit and the statement of reasons (DSA
      //   art. 17) outlive the account; the rows name the tombstone id. Where it ACTED as staff (actorId,
      //   liftedById) → null, like every other audit row above (done with AD-13's appeals, higher up).
      // ReadingProgress (DR-4), WatchlistItem (DR-8), WorkPreference (DR-3 hidden series) → DELETE: its own reading
      //   state, no purpose left (the trending score reads progress over a rolling 7 days, a score, not a record of the past).
      // UserBlock (MC-10), Connection (MC-8), both directions → DELETE: personal relations, same rule as Follow.
      await p.readingProgress.deleteMany({ where: { accountId } });
      await p.watchlistItem.deleteMany({ where: { accountId } });
      await p.workPreference.deleteMany({ where: { accountId } });
      await p.userBlock.deleteMany({ where: { OR: [{ blockerId: accountId }, { blockedId: accountId }] } });
      await p.connection.deleteMany({ where: { OR: [{ requesterId: accountId }, { addresseeId: accountId }] } });
      // Favorite (DR-9), Reaction (DR-9), MessageLike (MC-15) → KEEP: they feed counts others see
      //   (Work.favoriteCount, Chapter / Illustration.likeCount, a message's like count); tied to the
      //   tombstone id they identify nobody, and the likers list drops a deleted account (listLikes).
      // EditorVerificationRequest (AD-3) it filed → a still-pending one is DELETED (nothing left to decide);
      //   a decided one is KEPT as the staff decision record, without its free text (house, site, message).
      //   The staff's decisionNote stays: their statement, not the person's.
      await p.editorVerificationRequest.deleteMany({ where: { accountId, status: 'pending' } });
      await p.editorVerificationRequest.updateMany({ where: { accountId }, data: { houseName: '', website: null, message: null } });
      // PublisherHouse (Task 35) → cleared the same way (the row stays, like the decided requests); its logo bytes go
      //   with the personal media (`house_logo` is in PERSONAL_MEDIA_KINDS).
      await p.publisherHouse.updateMany({ where: { accountId }, data: { name: '', website: null, description: null, logoUrl: null, pendingName: null, pendingNameAt: null } });
      // Application (MC-4) it sent → a PENDING one is DELETED (withdrawn: nobody can decide on an erased
      //   account; its call's counter follows, like MC-7 remove). A decided one is KEPT as the call's record
      //   (an accepted one fills a seat), its samples cleared (they show the person's work: rows + URL) and its
      //   cover message erased (free text with no purpose left, consistent with AD-3's decided rows).
      const pending = await p.application.findMany({ where: { applicantId: accountId, status: 'pending' }, select: { id: true, callId: true } });
      if (pending.length) {
        await p.application.deleteMany({ where: { id: { in: pending.map((a) => a.id) } } });
        // one application per person per call (@@unique), so each call loses exactly one
        await p.projectCall.updateMany({ where: { id: { in: pending.map((a) => a.callId) }, applicationCount: { gt: 0 } }, data: { applicationCount: { decrement: 1 } } });
      }
      await p.applicationAsset.deleteMany({ where: { application: { applicantId: accountId } } });
      await p.application.updateMany({ where: { applicantId: accountId }, data: { sampleUrl: '', message: '' } });
      // Invitation (MC-3) it sent or received, join requests included, still PENDING → closed as expired: nobody can
      //   answer for it, and an accepted join request would hand the tombstone a membership. Decided ones are KEPT.
      await p.invitation.updateMany({
        where: { status: 'pending', OR: [{ fromUserId: accountId }, { toUserId: accountId }] },
        data: { status: 'expired', respondedAt: new Date() },
      });

      // 8b. CS-11: the open contract proposals addressed to this person that nobody can sign any more (at most one
      //   other rights-holder of the bound title left, or no title) are closed as VOID here, at the source, recorded
      //   as the platform's act (no actor, reason account_erased). Nobody has to try signing first.
      voided = await voidContractsOfErasedTalent(tx, accountId, new Date());

      // 8c. Owner 2026-12-15: a BANNED account's address stays refused at sign-up after the erasure frees it. The ban
      //   already denylisted it (a keyed hash, never the address); written again here for a ban older than the denylist
      //   (idempotent). An unban or a lifted appeal removes it through the tombstone's id.
      if (account.bannedAt) await denyEmail(p, accountId, account.email);

      // 9. Tombstone Account — do NOT hard-delete (keeps ConsentRecord FK valid)
      //    email + profileSlug use per-id placeholders → freed for re-signup (RGPD-consistent)
      await p.account.update({
        where: { id: accountId },
        data: {
          displayName: ANONYMIZED_DISPLAY_NAME,
          email: `deleted+${accountId}@deleted.encre-et-plume.invalid`,
          profileSlug: `deleted-${accountId}`,
          passwordHash: tombstoneHash,
          avatar: null,
          birthdate: null, // DR-10 PII: no purpose once the account is gone
          unsubscribeKey: null, // F-16: no e-mail goes to a tombstone; its unsubscribe links stop resolving
          deletedAt: (row['deletedAt'] as Date | null) ?? new Date(),
        },
      });

      // ConsentRecord intentionally untouched — RGPD legal proof
    }, ERASURE_TX);

    // CS-11: each editor whose proposal was closed is told, after commit, best-effort: a queue outage never fails the
    // erasure, and the log names the contract id only (no personal data). BEFORE afterCommit, whose failure fails the
    // job on purpose: its retry skips the tombstone's transaction, so these would never be sent.
    for (const c of voided) {
      try {
        await this.queues.enqueue(
          'notifications-fanout',
          'contract-void',
          { recipientId: c.editorId, type: 'contract_reply', refId: c.id, message: voidNotice(c.title) },
          { idempotencyKey: `contract-void-${c.id}` },
        );
      } catch {
        this.logger.warn(`contract ${c.id} void notice not queued`);
      }
    }

    // MC-3 × CS-10: one decider fewer on each work it left: its join requests settled after commit. A failure fails the
    // job; the retry finds the tombstone and settles again (idempotent), then runs afterCommit.
    await this.settleJoins(leftWorks);

    // After commit, from the transaction's own decisions (the mark, the final payout): a failure here fails the
    // job, whose retry finds the tombstone and queues them again (same keys, a re-queue is a no-op).
    await this.afterCommit(accountId);

    // AD-10: no log row for the erasure itself: its actor is the person just erased (the row would be nulled).
    this.logger.log(`AccountErasure complete for accountId=${accountId}`);
  }

  /**
   * MC-3 Mode B: a join request every remaining leader had accepted would otherwise wait forever on the erased one.
   * Each project in its own short transaction under the group lock (Project, then Work), never inside the erasure's,
   * which holds the Work first. A failure fails the job: its retry (the tombstone path) settles again; idempotent.
   */
  private async settleJoins(workIds: string[]): Promise<void> {
    if (workIds.length === 0) return;
    const projects = await this.prisma.project.findMany({ where: { workId: { in: workIds }, deletedAt: null }, select: { id: true, workId: true } });
    for (const project of projects) {
      const outcomes = await this.prisma.$transaction(async (tx) => {
        await lockGroup(tx, project.id, project.workId);
        return settleJoinRequests(tx, project.id);
      });
      for (const o of outcomes) {
        await this.queues.enqueue('notifications-fanout', 'join-outcome', { recipientId: o.fromUserId, type: 'invitation', refId: o.invitationId, message: joinOutcomeMessage(o) }, { idempotencyKey: `join-outcome-${o.invitationId}` });
        const rights = o.joined ? await rightsConsentNotice(this.prisma, o.workId) : null;
        if (rights) {
          await this.queues.enqueue('notifications-fanout', 'rights-consent', { recipientId: o.fromUserId, type: 'project_activity', refId: rights.refId, message: rights.message }, { idempotencyKey: `rights-join-${rights.refId}-${o.fromUserId}` });
        }
      }
    }
  }

  /**
   * What the committed erasure decided, queued (never called inline: each job retries while the provider is
   * down; each is keyed, so queueing twice is a no-op): its final payout; one provider cancel per subscription
   * it stopped, now rather than at the period end (nobody is left to use the access, or to earn); and, to each
   * OTHER live person whose subscription it stopped, an in-app notice and the mandatory e-mail (MR-6): the page
   * closed, no further charge. Sent once: keyed by the subscription.
   */
  private async afterCommit(accountId: string): Promise<void> {
    const payouts = await this.prisma.payout.findMany({ where: { creatorId: accountId, status: 'processing' }, select: { id: true } });
    for (const p of payouts) await enqueuePayout(this.queues, p.id);
    const stopped = await this.prisma.subscription.findMany({
      where: { cancelledByErasure: accountId },
      select: {
        id: true, providerRef: true, supporterId: true, scope: true, scopeId: true,
        tier: { select: { priceCents: true } },
        supporter: { select: { email: true, displayName: true, deletedAt: true } },
      },
    });
    const told = stopped.filter((s) => s.supporterId !== accountId && !s.supporter.deletedAt);
    const titles = new Map(
      (await this.prisma.work.findMany({ where: { id: { in: told.filter((s) => s.scope === 'project').map((s) => s.scopeId) } }, select: { id: true, title: true } })).map((w) => [w.id, w.title]),
    );
    for (const sub of stopped) {
      if (sub.providerRef) {
        await this.queues.enqueue<SubscriptionCancelJob>('account-erasure', SUBSCRIPTION_CANCEL_JOB, { providerRef: sub.providerRef }, { idempotencyKey: `erasure-cancel-${sub.id}`, ...RETRY });
      }
    }
    for (const sub of told) {
      const euros = (sub.tier.priceCents / 100).toLocaleString('fr-FR', { minimumFractionDigits: sub.tier.priceCents % 100 ? 2 : 0 });
      // The erased creator is never named: its page is « une page de soutien »; a work keeps its title.
      const page = sub.scope === 'project' && titles.has(sub.scopeId) ? `La page de soutien de « ${titles.get(sub.scopeId)} »` : 'Une page de soutien que vous suiviez';
      const notice = `${page} a fermé : votre abonnement de ${euros} € par mois est arrêté, aucun autre prélèvement ne sera effectué.`;
      await this.queues.enqueue('notifications-fanout', 'support', { recipientId: sub.supporterId, type: 'support', refId: sub.id, message: notice }, { idempotencyKey: `erasure-notice-${sub.id}` });
      await this.email.send('support_page_closed', sub.supporter.email, { displayName: sub.supporter.displayName, notice }, { idempotencyKey: `erasure-notice-mail-${sub.id}` });
    }
  }

  /**
   * An erased account's open checkout, closed. Paid meanwhile (the provider answers 409): a donation is a
   * one-off, done; a subscription is cancelled like the others once its payment activated it (until the
   * webhook lands, the job fails and retries).
   * The money taken in that window goes back (MR-7): the ledger refunds in full, idempotently, any first payment
   * (and any gift) made by an erased payer or for a page or work nobody is left to receive, stops that subscription
   * with no access, and its refund job ends it at the provider (ledger.ts, refunds.ts). Such a subscription is
   * already cancelled when this job sees it.
   */
  private async expireCheckout({ sessionId, subscriptionId, reason }: CheckoutExpireJob): Promise<void> {
    try {
      await this.provider.expireCheckout(sessionId);
      return;
    } catch (e) {
      if (!(e instanceof ConflictException)) throw e; // the provider is down: retry
    }
    if (!subscriptionId) return;
    const sub = await this.prisma.subscription.findUnique({ where: { id: subscriptionId }, select: { status: true, providerRef: true, supporterId: true, scopeId: true } });
    if (!sub || !LIVE.includes(sub.status)) {
      if (sub?.status === 'pending') throw new Error(`checkout ${sessionId} paid, subscription ${subscriptionId} not active yet`);
      return;
    }
    if (sub.providerRef) await this.provider.cancelSubscription(sub.providerRef, { atPeriodEnd: false });
    const deleted = reason === 'project_deleted';
    await this.prisma.subscription.updateMany({
      where: { id: subscriptionId, status: { in: LIVE } },
      data: { status: 'cancelled', cancelledAt: new Date(), ...(deleted ? {} : { cancelledByErasure: sub.supporterId }) },
    });
    if (!deleted) return;
    // CS-16: paid just before the delete, activated after it: told like every other support the delete stopped.
    const [support, work] = await Promise.all([
      this.prisma.subscription.findUnique({ where: { id: subscriptionId }, select: SUPPORT_SELECT }),
      this.prisma.work.findUnique({ where: { id: sub.scopeId }, select: { title: true } }),
    ]);
    if (support && work) await tellSupporters({ queue: this.queues, email: this.email, logger: this.logger }, work.title, [support], 'project-deleted');
  }
}

type Tx = Parameters<Parameters<PrismaService['$transaction']>[0]>[0];

const LEADS = new Set(['leader', 'coleader']);

/**
 * F-14 × CS-10 (ruling, fix round 1): the erased owner's project passes to a deterministic remaining member: the
 * earliest joined live co-leader (leader or co-leader), else the earliest joined live member (WorkCreator ids are
 * UUIDv7: time-ordered). They become its leader. Recorded as a `leader_changed` in the group history, in the
 * erased person's name. The Project row is already locked by the caller (Project before Work).
 */
async function handOverProject(tx: Tx, accountId: string, project: { id: string; workId: string }): Promise<void> {
  const heirs = await tx.workCreator.findMany({
    where: { workId: project.workId, retiredAt: null, accountId: { not: accountId }, account: { deletedAt: null } },
    select: { id: true, accountId: true, groupRole: true },
    orderBy: { id: 'asc' },
  });
  const heir = heirs.find((h) => LEADS.has(h.groupRole)) ?? heirs[0];
  if (!heir) return;
  await tx.project.update({ where: { id: project.id }, data: { ownerId: heir.accountId } });
  if (heir.groupRole !== 'leader') await tx.workCreator.update({ where: { id: heir.id }, data: { groupRole: 'leader' } });
  await tx.groupEvent.create({
    data: {
      workId: project.workId,
      actorId: accountId,
      subjectId: heir.accountId,
      kind: 'leader_changed',
      before: { groupRole: heir.groupRole },
      after: { groupRole: 'leader', owner: true, reason: 'account_erased' },
    },
  });
}

/**
 * F-14 × CS-10 (ruling, MR-6): the erased member leaves a work that keeps live members. Its credit is retired
 * like a CS-10 departure (rights and share zeroed, role and order kept); its percentage goes to the remaining
 * live members pro rata (redistributeShare), versioned before and after (reason 'account_erased'); the group
 * history gets its 'left' and each 'share_changed', in its name (the tombstone). Lock order: Work → WorkCreator
 * (taken by the caller), nothing after it but rows this transaction already holds or creates.
 */
async function retireErasedMember(
  tx: Tx,
  accountId: string,
  row: { id: string; workId: string; groupRole: string; permissions: string[]; sharePct: number },
): Promise<void> {
  await snapshotSplit(tx, 'project', row.workId); // the split in force until now
  const others = await tx.workCreator.findMany({
    where: { workId: row.workId, retiredAt: null, accountId: { not: accountId }, account: { deletedAt: null } },
    select: { id: true, accountId: true, sharePct: true },
    orderBy: { accountId: 'asc' },
  });
  const next = redistributeShare(row.sharePct, others.map((o) => ({ accountId: o.accountId, pct: o.sharePct })));
  await tx.workCreator.update({ where: { id: row.id }, data: { retiredAt: new Date(), groupRole: 'member', permissions: [], sharePct: 0 } });
  const moved = others.map((o, i) => ({ ...o, to: next[i].pct })).filter((o) => o.to !== o.sharePct);
  for (const o of moved) await tx.workCreator.update({ where: { id: o.id }, data: { sharePct: o.to } });
  await snapshotSplit(tx, 'project', row.workId, 'account_erased');
  // Keyed by the work only (the history's durable key, read by work): a projectId FK would take a KEY SHARE lock
  // on the Project row while this holds Work FOR UPDATE, the reverse of the CS-11 / publish order (Project, then
  // Work). Work alone is already ours.
  const at = { workId: row.workId, actorId: accountId };
  await tx.groupEvent.createMany({
    data: [
      { ...at, subjectId: accountId, kind: 'left', before: { groupRole: row.groupRole, permissions: row.permissions, sharePct: row.sharePct }, after: { reason: 'account_erased' } },
      ...moved.map((o) => ({ ...at, subjectId: o.accountId, kind: 'share_changed', before: { sharePct: o.sharePct }, after: { sharePct: o.to, reason: 'account_erased' } })),
    ],
  });
  // CS-11, as on any departure (members.service revoke): it can complete the rights agreement; keep the withdrawn
  // clauses and held releases in step. Work is already locked here (FOR UPDATE), so its NO KEY UPDATE adds no wait.
  await syncRightsOptOuts(tx, row.workId);
  // CS-10, as on any departure (members.service retire): a pending split no longer matches the split in force, and a
  // demotion / removal about this person is moot. An UPDATE of non-key columns, under the Work lock already held.
  await tx.groupProposal.updateMany({
    where: { workId: row.workId, status: 'pending', OR: [{ kind: 'split' }, { subjectId: accountId }] },
    data: { status: 'cancelled', decidedAt: new Date() },
  });
}
