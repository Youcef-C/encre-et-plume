-- AD-12 « Finances »: the admin's financial administration. Chargebacks as a worklist (Dispute, written by the
-- `charge.dispute.*` events), manual corrections of a creator's balance (BalanceAdjustment, append-only, paid out once
-- through PayoutItem.adjustmentId), payout freezes (PayoutFreeze), and the admin's actions (FinanceAudit, append-only,
-- one per action and idempotency key, mirrored into the AD-10 UserActionLog in the same transaction).
-- Sorts after 20261216400000_ad10_user_action_log (ep_log_action).

-- AlterTable: a payout item settles an earning's share OR an adjustment, exactly one.
ALTER TABLE "PayoutItem" ADD COLUMN "adjustmentId" UUID,
ALTER COLUMN "earningId" DROP NOT NULL;
ALTER TABLE "PayoutItem" ADD CONSTRAINT "PayoutItem_source_check" CHECK (num_nonnulls("earningId", "adjustmentId") = 1);

-- CreateTable
CREATE TABLE "Dispute" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "pspDisputeId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "reason" TEXT,
    "dueBy" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Dispute_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Dispute_status_check" CHECK ("status" IN ('received', 'evidence_required', 'won', 'lost'))
);

-- CreateTable
CREATE TABLE "BalanceAdjustment" (
    "id" UUID NOT NULL,
    "creatorId" UUID NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "adminId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BalanceAdjustment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BalanceAdjustment_amountCents_check" CHECK ("amountCents" <> 0),
    CONSTRAINT "BalanceAdjustment_reason_check" CHECK (length(btrim("reason")) > 0)
);

-- CreateTable
CREATE TABLE "PayoutFreeze" (
    "accountId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "frozenById" UUID NOT NULL,
    "frozenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayoutFreeze_pkey" PRIMARY KEY ("accountId"),
    CONSTRAINT "PayoutFreeze_reason_check" CHECK (length(btrim("reason")) > 0)
);

-- CreateTable
CREATE TABLE "FinanceAudit" (
    "id" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" UUID NOT NULL,
    "amountCents" INTEGER,
    "reason" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceAudit_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FinanceAudit_reason_check" CHECK (length(btrim("reason")) > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "Dispute_pspDisputeId_key" ON "Dispute"("pspDisputeId");
CREATE INDEX "Dispute_paymentId_idx" ON "Dispute"("paymentId");
CREATE INDEX "Dispute_status_createdAt_idx" ON "Dispute"("status", "createdAt");
CREATE INDEX "BalanceAdjustment_creatorId_createdAt_idx" ON "BalanceAdjustment"("creatorId", "createdAt");
CREATE INDEX "BalanceAdjustment_adminId_idx" ON "BalanceAdjustment"("adminId");
CREATE INDEX "BalanceAdjustment_createdAt_idx" ON "BalanceAdjustment"("createdAt");
CREATE INDEX "PayoutFreeze_frozenById_idx" ON "PayoutFreeze"("frozenById");
CREATE UNIQUE INDEX "FinanceAudit_idempotencyKey_key" ON "FinanceAudit"("idempotencyKey");
CREATE INDEX "FinanceAudit_targetType_targetId_createdAt_idx" ON "FinanceAudit"("targetType", "targetId", "createdAt");
CREATE INDEX "FinanceAudit_actorId_idx" ON "FinanceAudit"("actorId");
CREATE UNIQUE INDEX "PayoutItem_adjustmentId_key" ON "PayoutItem"("adjustmentId");

-- AddForeignKey
ALTER TABLE "PayoutItem" ADD CONSTRAINT "PayoutItem_adjustmentId_fkey" FOREIGN KEY ("adjustmentId") REFERENCES "BalanceAdjustment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Dispute" ADD CONSTRAINT "Dispute_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BalanceAdjustment" ADD CONSTRAINT "BalanceAdjustment_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BalanceAdjustment" ADD CONSTRAINT "BalanceAdjustment_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayoutFreeze" ADD CONSTRAINT "PayoutFreeze_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayoutFreeze" ADD CONSTRAINT "PayoutFreeze_frozenById_fkey" FOREIGN KEY ("frozenById") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FinanceAudit" ADD CONSTRAINT "FinanceAudit_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AD-10: every admin financial action lands in the admin's log, in the action's own transaction. The motif stays in
-- FinanceAudit (it can name a person); the log holds the action, its target and the amount only.
CREATE OR REPLACE FUNCTION ep_log_finance_audit() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."actorId", NEW."action", NEW."targetType", NEW."targetId",
    CASE WHEN NEW."amountCents" IS NULL THEN NULL ELSE jsonb_build_object('amountCents', NEW."amountCents") END, NEW."createdAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "FinanceAudit_action_log" ON "FinanceAudit";
CREATE TRIGGER "FinanceAudit_action_log" AFTER INSERT ON "FinanceAudit" FOR EACH ROW EXECUTE FUNCTION ep_log_finance_audit();
