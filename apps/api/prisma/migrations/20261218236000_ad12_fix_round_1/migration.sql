-- AD-12 fix round 1.
-- A balance adjustment is a correction, not revenue: no commission or VAT on it. A payout records what it carried
-- (net = gross revenue shares − commission − VAT + adjustments).
ALTER TABLE "Payout" ADD COLUMN "adjustmentCents" INTEGER NOT NULL DEFAULT 0;
-- A payout whose creator was frozen before its transfer is parked (« held »): not transferred, its shares still settled
-- by it; lifting the freeze queues it again.
ALTER TABLE "Payout" DROP CONSTRAINT "Payout_status_check";
ALTER TABLE "Payout" ADD CONSTRAINT "Payout_status_check" CHECK ("status" IN ('processing', 'held', 'paid', 'failed'));
-- « Preuves envoyées » is the staff's own flag; the status stays the provider's. The provider event time orders the
-- non-final status moves (an older event never moves it back).
ALTER TABLE "Dispute" ADD COLUMN "evidenceSubmittedAt" TIMESTAMP(3),
ADD COLUMN "providerEventAt" TIMESTAMP(3);
-- The « Transactions » list: a 90-day window by default, each ledger read by its date.
CREATE INDEX "Payment_createdAt_idx" ON "Payment"("createdAt");
CREATE INDEX "Refund_createdAt_idx" ON "Refund"("createdAt");
CREATE INDEX "Payout_requestedAt_idx" ON "Payout"("requestedAt");
