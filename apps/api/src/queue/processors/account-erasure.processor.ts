import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { Job } from 'bullmq';
import * as bcrypt from 'bcryptjs';
import type { JobProcessor } from '../job-processor';
import type { AccountErasureJob } from '@encre-et-plume/shared';
import { ANONYMIZED_DISPLAY_NAME } from '@encre-et-plume/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { MediaService } from '../../media/media.service';
import { ProjectDeletionService } from '../../projects/project-deletion.service';
import { deleteSoleProjects } from '../../projects/project-purge';
import { QueueService } from '../queue.service';
import { voidContractsOfErasedTalent, voidNotice } from '../../editeur/contract-void';

const BCRYPT_ROUNDS = 10;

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
  ) {}

  async process(data: AccountErasureJob, _job: Job): Promise<void> {
    const { accountId } = data;

    const account = await this.prisma.account.findUnique({ where: { id: accountId } });

    // Idempotent: account missing or already tombstoned
    if (!account) {
      this.logger.debug(`AccountErasure: account ${accountId} not found, idempotent skip`);
      return;
    }

    const row = account as unknown as Record<string, unknown>;
    if (row['displayName'] === ANONYMIZED_DISPLAY_NAME) {
      this.logger.debug(`AccountErasure: account ${accountId} already tombstoned, idempotent skip`);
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
    // ✓ ContractProposal / ContractEvent (PE-4, editorId/talentId/actorId) — KEPT (contract + billing record;
    //   the tombstoned Account keeps the FKs valid, and the API serves the party name anonymised)
    // ✓ ContractSignature / RightsAgreement / RightsConsent (CS-11) — KEPT (who signed or accepted which terms is the
    //   record the rest of the group and a publisher contract rely on; tied to the tombstone, names served anonymised)
    // ✓ Account — TOMBSTONE (keep row so ConsentRecord FK is valid; free email+slug for re-signup)
    // ✓ RGPD follow-up 2026-12-14: the models that landed after F-14 — decision table at step 8 below.

    let voided: { id: string; editorId: string; title: string | null }[] = [];
    await this.prisma.$transaction(async (tx) => {
      const p = tx as typeof this.prisma;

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
      // AD-10: its action log, same rule (KEEP, actor nulled), and the ip + browser of its sessions go with it.
      //   Rows where it is only the target (an admin's decision about it) are the admin's record: untouched.
      await p.userActionLog.updateMany({ where: { actorId: accountId }, data: { actorId: null, ip: null, userAgent: null } });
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

      // ContestVote (PUB-7) → DELETE. A personal choice; tallies already exclude a tombstoned voter.
      await p.contestVote.deleteMany({ where: { voterId: accountId } });
      // ContestEntry → DELETE while the results are unpublished (a withdrawal: frees the work for a
      //   co-creator, its votes and jury notes cascade); KEEP once published (the ranking is a public
      //   record others rely on; public reads already hide a tombstoned participant).
      await p.contestEntry.deleteMany({ where: { participantId: accountId, contest: { resultsPublishedAt: null } } });

      // Donation (MR-3) → KEEP amount, status and dates (accounting: Code de commerce L123-22, 10 years);
      //   the message is personal free text and goes.
      await p.donation.updateMany({ where: { donorId: accountId }, data: { message: null } });
      // Subscription (MR-1), Earning, RevenueSplit → KEEP untouched: accounting retention (L123-22) and
      //   « revenue is attributed when EARNED » — payouts settle against the recorded split version,
      //   which names the tombstone id. Cancelling an active subscription at the PSP is MR-4's seam.
      // ContractProposal / ContractEvent (PE-4) → KEEP untouched (see the checklist above).

      // RGPD follow-up part 2 (2026-12-14). Model → action → reason.
      // Sanction (AD-6) about it → KEEP whole: the moderation audit and the statement of reasons (DSA
      //   art. 17) outlive the account; the rows name the tombstone id. Where it ACTED as staff (actorId,
      //   liftedById) → null, like every other audit row above (done with AD-13's appeals, higher up).
      // ReadingProgress (DR-4), WatchlistItem (DR-8) → DELETE: its own reading state, no purpose left (the
      //   trending score reads progress over a rolling 7 days, a score, not a record of the past).
      // UserBlock (MC-10), Connection (MC-8), both directions → DELETE: personal relations, same rule as Follow.
      await p.readingProgress.deleteMany({ where: { accountId } });
      await p.watchlistItem.deleteMany({ where: { accountId } });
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

      // 8b. CS-11: the open contract proposals addressed to this person that nobody can sign any more (at most one
      //   other rights-holder of the bound title left, or no title) are closed as VOID here, at the source, recorded
      //   as the platform's act (no actor, reason account_erased). Nobody has to try signing first.
      voided = await voidContractsOfErasedTalent(tx, accountId, new Date());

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
          deletedAt: (row['deletedAt'] as Date | null) ?? new Date(),
        },
      });

      // ConsentRecord intentionally untouched — RGPD legal proof
    });

    // CS-11: each editor whose proposal was closed is told, after commit, best-effort: a queue outage never fails the
    // erasure, and the log names the contract id only (no personal data).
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

    // AD-10: no log row for the erasure itself: its actor is the person just erased (the row would be nulled).
    this.logger.log(`AccountErasure complete for accountId=${accountId}`);
  }
}
