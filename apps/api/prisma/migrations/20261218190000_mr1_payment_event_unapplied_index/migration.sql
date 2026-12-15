-- MR-1 × MR-6: the dead-letter re-drive reads the payment events still unapplied, oldest first, every 10
-- minutes. Partial: applied events (nearly all of them) stay out of the index.
CREATE INDEX "PaymentEvent_unapplied_idx" ON "PaymentEvent"("receivedAt") WHERE "processedAt" IS NULL;
