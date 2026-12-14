-- MR-5: what a subscription charge paid for, recorded WHEN EARNED (never re-read later from the
-- subscription's current tier): its tier, and whether it was the first charge, a renewal or an upgrade's
-- proration. « Par palier » revenue and « Activité récente » read them. Donations leave both null.

-- AlterTable
ALTER TABLE "Earning" ADD COLUMN "tierId" UUID;
ALTER TABLE "Earning" ADD COLUMN "reason" TEXT;
ALTER TABLE "Earning" ADD CONSTRAINT "Earning_reason_check" CHECK ("reason" IN ('first', 'renewal', 'upgrade'));

-- CreateIndex (every FK is indexed)
CREATE INDEX "Earning_tierId_idx" ON "Earning"("tierId");

-- AddForeignKey
ALTER TABLE "Earning" ADD CONSTRAINT "Earning_tierId_fkey" FOREIGN KEY ("tierId") REFERENCES "SupportTier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill the charges recorded before MR-5: the subscription's tier; the earliest charge of a subscription
-- is its first, the others renewals (an earlier upgrade cannot be told apart any more).
UPDATE "Earning" e SET "tierId" = s."tierId" FROM "Subscription" s WHERE e."subscriptionId" = s."id" AND e."tierId" IS NULL;
UPDATE "Earning" e
SET "reason" = CASE
  WHEN e."id" = (SELECT f."id" FROM "Earning" f WHERE f."subscriptionId" = e."subscriptionId" ORDER BY f."earnedAt", f."id" LIMIT 1) THEN 'first'
  ELSE 'renewal' END
WHERE e."subscriptionId" IS NOT NULL AND e."reason" IS NULL;
