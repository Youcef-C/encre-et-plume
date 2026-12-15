-- AD-9 « Approuver »: an editor's contest waits for the staff (submittedAt set, publishedAt null) before it goes live.
-- A refusal clears submittedAt and keeps the reason for the editor. The staff queue reads submittedAt.
ALTER TABLE "Contest" ADD COLUMN "submittedAt" TIMESTAMP(3), ADD COLUMN "rejectionReason" TEXT;
CREATE INDEX "Contest_submittedAt_idx" ON "Contest"("submittedAt");
-- AD-9: the editor hears the staff's decision on their contest.
ALTER TYPE "NotifType" ADD VALUE 'contest_review';
