-- MR-3: one-off donations « Soutien libre » (same payments seam and earnings ledger as MR-1) and the
-- creator's notice for them.

-- AlterEnum
ALTER TYPE "NotifType" ADD VALUE 'donation';

-- CreateTable
CREATE TABLE "Donation" (
    "id" UUID NOT NULL,
    "donorId" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" UUID NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "message" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "checkoutRef" TEXT,
    "providerRef" TEXT,
    "paidAt" TIMESTAMP(3),
    "thankedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Donation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Donation_amountCents_check" CHECK ("amountCents" > 0)
);

-- AlterTable
ALTER TABLE "Earning" ADD COLUMN "donationId" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "Donation_checkoutRef_key" ON "Donation"("checkoutRef");

-- CreateIndex: the owner's list (newest paid first) and the month aggregates.
CREATE INDEX "Donation_scope_scopeId_status_paidAt_idx" ON "Donation"("scope", "scopeId", "status", "paidAt");

-- CreateIndex
CREATE INDEX "Donation_donorId_idx" ON "Donation"("donorId");

-- CreateIndex
CREATE INDEX "Earning_donationId_idx" ON "Earning"("donationId");

-- AddForeignKey
ALTER TABLE "Donation" ADD CONSTRAINT "Donation_donorId_fkey" FOREIGN KEY ("donorId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Earning" ADD CONSTRAINT "Earning_donationId_fkey" FOREIGN KEY ("donationId") REFERENCES "Donation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
