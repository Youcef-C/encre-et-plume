-- Fix round 1 (MC-3 Mode B × CS-10). Additive.
--  - A join request expires like a proposal does: `Invitation.expiresAt` (set for join requests only) and the
--    `expired` status. A request nobody can settle any more no longer stays pending forever.
--  - A proposer may withdraw a pending proposal: the `withdrawn` status.
ALTER TYPE "InvitationStatus" ADD VALUE IF NOT EXISTS 'expired';

ALTER TABLE "Invitation" ADD COLUMN "expiresAt" TIMESTAMP(3);
UPDATE "Invitation" SET "expiresAt" = "createdAt" + INTERVAL '10 days' WHERE "kind" = 'join' AND "expiresAt" IS NULL;

ALTER TABLE "GroupProposal" DROP CONSTRAINT "GroupProposal_status_check";
ALTER TABLE "GroupProposal" ADD CONSTRAINT "GroupProposal_status_check"
  CHECK ("status" IN ('pending', 'applied', 'refused', 'expired', 'cancelled', 'withdrawn'));
