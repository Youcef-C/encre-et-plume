-- MR-6 « Versements »: payouts settle each creator's share of the earnings ledger under the split version
-- RECORDED on each earning; the payout method keeps the IBAN's last 4 digits and the provider's account id.
-- F-14 × CS-10: a RevenueSplit version says why it was appended when it was not a CS-10 change.

-- AlterTable
ALTER TABLE "RevenueSplit" ADD COLUMN "reason" TEXT;
ALTER TABLE "RevenueSplit" ADD CONSTRAINT "RevenueSplit_reason_check" CHECK ("reason" IN ('account_erased'));

-- CreateTable
CREATE TABLE "Payout" (
    "id" UUID NOT NULL,
    "creatorId" UUID NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "grossCents" INTEGER NOT NULL,
    "commissionCents" INTEGER NOT NULL,
    "vatCents" INTEGER NOT NULL,
    "netCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'processing',
    "destinationRef" TEXT,
    "providerRef" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP(3),

    CONSTRAINT "Payout_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Payout_status_check" CHECK ("status" IN ('processing', 'paid', 'failed')),
    CONSTRAINT "Payout_amounts_check" CHECK ("grossCents" > 0 AND "netCents" = "grossCents" - "commissionCents" - "vatCents")
);

-- CreateTable
CREATE TABLE "PayoutItem" (
    "id" UUID NOT NULL,
    "payoutId" UUID NOT NULL,
    "earningId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "amountCents" INTEGER NOT NULL,

    CONSTRAINT "PayoutItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PayoutItem_amountCents_check" CHECK ("amountCents" > 0)
);

-- CreateTable
CREATE TABLE "PayoutMethod" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "ibanLast4" TEXT NOT NULL,
    "providerRef" TEXT,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayoutMethod_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (every FK is indexed)
CREATE INDEX "Payout_creatorId_requestedAt_idx" ON "Payout"("creatorId", "requestedAt");
CREATE INDEX "Payout_status_requestedAt_idx" ON "Payout"("status", "requestedAt");
CREATE UNIQUE INDEX "Payout_providerRef_key" ON "Payout"("providerRef");
-- No double withdrawal: one payout in flight per creator.
CREATE UNIQUE INDEX "Payout_one_in_flight_key" ON "Payout"("creatorId") WHERE "status" = 'processing';
-- An earning's share is paid once per payee (a failed payout deletes its items, releasing them).
CREATE UNIQUE INDEX "PayoutItem_earningId_accountId_key" ON "PayoutItem"("earningId", "accountId");
CREATE INDEX "PayoutItem_payoutId_idx" ON "PayoutItem"("payoutId");
CREATE UNIQUE INDEX "PayoutMethod_accountId_key" ON "PayoutMethod"("accountId");
CREATE UNIQUE INDEX "PayoutMethod_providerRef_key" ON "PayoutMethod"("providerRef");

-- AddForeignKey
ALTER TABLE "Payout" ADD CONSTRAINT "Payout_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayoutItem" ADD CONSTRAINT "PayoutItem_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "Payout"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PayoutItem" ADD CONSTRAINT "PayoutItem_earningId_fkey" FOREIGN KEY ("earningId") REFERENCES "Earning"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayoutMethod" ADD CONSTRAINT "PayoutMethod_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
