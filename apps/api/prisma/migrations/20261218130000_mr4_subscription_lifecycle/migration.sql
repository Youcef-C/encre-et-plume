-- MR-4: subscriptions management. A cancelled subscription keeps its access until "currentPeriodEnd";
-- "cancelledAt" is when it stopped renewing (the supporter's cancel, or the provider ending it).
-- Statuses: pending | active | past_due (a renewal failed, the provider retries) | cancelled.

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN "cancelledAt" TIMESTAMP(3);
