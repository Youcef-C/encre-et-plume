-- MR-7 « Mes paiements »: the payer's side of every charge (Payment, with a sequential gap-free receipt number),
-- refund requests (decided by the staff, AD-12) and refunds. A refund, a dispute hold or its release is an Earning of
-- its own that REVERSES the original against the same split version (Earning.reversesId), so a payee's share of it is
-- cancelled while unpaid, or deducted from that payee's next payouts once paid (a negative PayoutItem).

-- AlterEnum
ALTER TYPE "NotifType" ADD VALUE 'payment';

-- AlterTable: the reversal entries
ALTER TABLE "Earning" ADD COLUMN "reversesId" UUID;
ALTER TABLE "Earning" DROP CONSTRAINT "Earning_reason_check";
ALTER TABLE "Earning" ADD CONSTRAINT "Earning_reason_check" CHECK ("reason" IN ('first', 'renewal', 'upgrade', 'refund', 'dispute', 'dispute_release'));
ALTER TABLE "Earning" ADD CONSTRAINT "Earning_reversesId_fkey" FOREIGN KEY ("reversesId") REFERENCES "Earning"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
CREATE INDEX "Earning_reversesId_idx" ON "Earning"("reversesId");

-- A refunded share already paid out is a negative item, settled by the payee's next payout.
ALTER TABLE "PayoutItem" DROP CONSTRAINT "PayoutItem_amountCents_check";
ALTER TABLE "PayoutItem" ADD CONSTRAINT "PayoutItem_amountCents_check" CHECK ("amountCents" <> 0);

-- CreateTable
CREATE TABLE "Payment" (
    "id" UUID NOT NULL,
    "payerId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "refId" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" UUID NOT NULL,
    "tierId" UUID,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'eur',
    "vatCents" INTEGER,
    "refundedCents" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL,
    "receiptNumber" INTEGER,
    "providerRef" TEXT NOT NULL,
    "paymentIntentRef" TEXT,
    "earningId" UUID,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Payment_kind_check" CHECK ("kind" IN ('subscription', 'donation')),
    CONSTRAINT "Payment_status_check" CHECK ("status" IN ('paid', 'failed', 'partially_refunded', 'refunded')),
    CONSTRAINT "Payment_amounts_check" CHECK ("amountCents" > 0 AND "refundedCents" BETWEEN 0 AND "amountCents"),
    -- A paid charge has its receipt; a failed attempt none.
    CONSTRAINT "Payment_receipt_check" CHECK (("status" = 'failed') = ("receiptNumber" IS NULL))
);

CREATE TABLE "ReceiptCounter" (
    "id" INTEGER NOT NULL,
    "value" INTEGER NOT NULL,

    CONSTRAINT "ReceiptCounter_pkey" PRIMARY KEY ("id")
);
INSERT INTO "ReceiptCounter" ("id", "value") VALUES (1, 0);

CREATE TABLE "RefundRequest" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "requesterId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "details" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundRequest_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RefundRequest_reason_check" CHECK ("reason" IN ('paid_by_mistake', 'wrong_amount', 'content_unavailable', 'other')),
    CONSTRAINT "RefundRequest_status_check" CHECK ("status" IN ('pending', 'approved', 'denied'))
);

CREATE TABLE "Refund" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "requestId" UUID,
    "actorId" UUID,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "providerRef" TEXT,
    "failureCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),
    "redriveCount" INTEGER NOT NULL DEFAULT 0,
    "redrivenAt" TIMESTAMP(3),

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Refund_amountCents_check" CHECK ("amountCents" > 0),
    CONSTRAINT "Refund_reason_check" CHECK ("reason" IN ('request', 'admin', 'closed', 'provider', 'dispute_lost')),
    CONSTRAINT "Refund_status_check" CHECK ("status" IN ('pending', 'succeeded', 'failed'))
);

-- CreateIndex (every FK is indexed)
CREATE UNIQUE INDEX "Payment_receiptNumber_key" ON "Payment"("receiptNumber");
CREATE UNIQUE INDEX "Payment_providerRef_key" ON "Payment"("providerRef");
CREATE UNIQUE INDEX "Payment_earningId_key" ON "Payment"("earningId");
CREATE INDEX "Payment_payerId_createdAt_idx" ON "Payment"("payerId", "createdAt");
CREATE INDEX "Payment_paymentIntentRef_idx" ON "Payment"("paymentIntentRef");
CREATE INDEX "RefundRequest_paymentId_idx" ON "RefundRequest"("paymentId");
CREATE INDEX "RefundRequest_requesterId_createdAt_idx" ON "RefundRequest"("requesterId", "createdAt");
CREATE INDEX "RefundRequest_status_createdAt_idx" ON "RefundRequest"("status", "createdAt");
CREATE INDEX "RefundRequest_decidedById_idx" ON "RefundRequest"("decidedById");
-- One open request per payment.
CREATE UNIQUE INDEX "RefundRequest_one_open_key" ON "RefundRequest"("paymentId") WHERE "status" = 'pending';
CREATE UNIQUE INDEX "Refund_providerRef_key" ON "Refund"("providerRef");
CREATE INDEX "Refund_paymentId_idx" ON "Refund"("paymentId");
CREATE INDEX "Refund_requestId_idx" ON "Refund"("requestId");
CREATE INDEX "Refund_actorId_idx" ON "Refund"("actorId");
CREATE INDEX "Refund_status_createdAt_idx" ON "Refund"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_payerId_fkey" FOREIGN KEY ("payerId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_earningId_fkey" FOREIGN KEY ("earningId") REFERENCES "Earning"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_requesterId_fkey" FOREIGN KEY ("requesterId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "RefundRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The payments of the earnings already recorded (one per charge), numbered in the order they were earned. Also
-- what the seeds call after writing their earnings. Takes the numbers under the counter's row lock.
CREATE FUNCTION ep_payments_from_earnings() RETURNS integer AS $$
  WITH todo AS (
    SELECT e.id, e.kind, e.scope, e."scopeId", e."tierId", e."amountCents", e.currency, e."providerRef", e."earnedAt",
      COALESCE(e."subscriptionId", e."donationId") AS "refId", COALESCE(s."supporterId", d."donorId") AS "payerId",
      CASE WHEN d."providerRef" LIKE 'pi\_%' THEN d."providerRef" END AS pi,
      ROW_NUMBER() OVER (ORDER BY e."earnedAt", e.id) AS n
    FROM "Earning" e
    LEFT JOIN "Subscription" s ON s.id = e."subscriptionId"
    LEFT JOIN "Donation" d ON d.id = e."donationId"
    WHERE e."reversesId" IS NULL
      AND e."amountCents" > 0
      AND COALESCE(s."supporterId", d."donorId") IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "Payment" p WHERE p."providerRef" = e."providerRef")
  ), counter AS (
    SELECT value FROM "ReceiptCounter" WHERE id = 1 FOR UPDATE
  ), ins AS (
    INSERT INTO "Payment" ("id", "payerId", "kind", "refId", "scope", "scopeId", "tierId", "amountCents", "currency", "status",
      "receiptNumber", "providerRef", "paymentIntentRef", "earningId", "paidAt", "createdAt")
    SELECT ep_uuid_v7(), t."payerId", t.kind, t."refId", t.scope, t."scopeId", t."tierId", t."amountCents", t.currency, 'paid',
      c.value + t.n, t."providerRef", t.pi, t.id, t."earnedAt", t."earnedAt"
    FROM todo t CROSS JOIN counter c
    RETURNING 1
  )
  UPDATE "ReceiptCounter" SET value = value + (SELECT count(*) FROM ins) WHERE id = 1 RETURNING (SELECT count(*) FROM ins)::integer;
$$ LANGUAGE sql VOLATILE;

SELECT ep_payments_from_earnings();
