-- MR-4 fix round 1: a downgrade takes effect at the PERIOD END. The row keeps its current tier (and perks)
-- until the renewal moves it to "nextTierId"; until then the supporter can cancel the scheduled change.

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN "nextTierId" UUID;

-- CreateIndex (every FK is indexed)
CREATE INDEX "Subscription_nextTierId_idx" ON "Subscription"("nextTierId");

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_nextTierId_fkey" FOREIGN KEY ("nextTierId") REFERENCES "SupportTier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
