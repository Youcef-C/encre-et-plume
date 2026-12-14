-- MR-1 fix round 1: the open checkout session on a pending subscription (expired and replaced when the
-- row is reused), and at most one PENDING row per supporter and scope (concurrent POST /subscriptions).

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN "checkoutRef" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_checkoutRef_key" ON "Subscription"("checkoutRef");

-- One pending row per supporter and scope: the second of two concurrent creates fails and reuses the first.
CREATE UNIQUE INDEX "Subscription_one_pending_per_scope_key" ON "Subscription"("supporterId", "scope", "scopeId") WHERE "status" = 'pending';
