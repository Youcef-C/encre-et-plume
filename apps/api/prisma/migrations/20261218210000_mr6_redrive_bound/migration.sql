-- MR-6 fix round 1: the dead-letter re-drive is bounded and pages past the head. Each payment event and payout
-- records how many times it was re-driven and when last; the sweep takes the least recently re-driven first (so
-- rows that keep failing cannot starve newer ones) and stops after 7 days (the reconciliation alerts a human).
-- The reconciliation reads the payouts paid on a day: (status, paidAt).

-- AlterTable
ALTER TABLE "PaymentEvent" ADD COLUMN "redriveCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PaymentEvent" ADD COLUMN "redrivenAt" TIMESTAMP(3);
ALTER TABLE "Payout" ADD COLUMN "redriveCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Payout" ADD COLUMN "redrivenAt" TIMESTAMP(3);

-- CreateIndex (the sweep's order, unapplied / in-flight rows only); replaces this stream's first re-drive index.
DROP INDEX IF EXISTS "PaymentEvent_unapplied_idx";
CREATE INDEX "PaymentEvent_redrive_idx" ON "PaymentEvent"("redrivenAt" ASC NULLS FIRST, "receivedAt") WHERE "processedAt" IS NULL;
CREATE INDEX "Payout_redrive_idx" ON "Payout"("redrivenAt" ASC NULLS FIRST, "requestedAt") WHERE "status" = 'processing';
CREATE INDEX "Payout_status_paidAt_idx" ON "Payout"("status", "paidAt");
