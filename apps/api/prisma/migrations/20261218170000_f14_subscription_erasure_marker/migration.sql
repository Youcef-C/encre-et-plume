-- F-14 × MR-4: the durable mark of the subscriptions an account erasure stopped (the erased account's id).
-- The erasure decides, under row locks, inside its transaction; the provider cancels are queued after
-- commit FROM this mark, so a retry (which skips the tombstoned account) still queues every one of them.
-- Not a foreign key: a tombstoned account is never deleted, and this is a mark, not a relation.

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN "cancelledByErasure" UUID;

-- CreateIndex
CREATE INDEX "Subscription_cancelledByErasure_idx" ON "Subscription"("cancelledByErasure");
