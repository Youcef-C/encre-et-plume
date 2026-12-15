-- MR-6 fix round 1: the bank refused a payout account's payout (Connect payout.failed): the payout is flagged and its
-- creator told (notification type payout); account events apply in the provider's time order.

-- AlterEnum
ALTER TYPE "NotifType" ADD VALUE 'payout';

-- AlterTable
ALTER TABLE "Payout" ADD COLUMN "bankFailedAt" TIMESTAMP(3);
ALTER TABLE "Payout" ADD COLUMN "bankFailureCode" TEXT;
ALTER TABLE "PayoutMethod" ADD COLUMN "providerEventAt" TIMESTAMP(3);
