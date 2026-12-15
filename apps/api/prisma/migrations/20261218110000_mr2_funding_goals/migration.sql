-- MR-2 funding goals: a description, and goals on a creator's profile as well as on a work.
-- Additive: workId becomes nullable, currentCents stays (unused: the current amount is computed).

-- AlterTable
ALTER TABLE "FundingGoal" ADD COLUMN "description" TEXT NOT NULL DEFAULT '',
ADD COLUMN "accountId" UUID,
ALTER COLUMN "workId" DROP NOT NULL;

-- Exactly one owner: a work (project scope) or an account (profile scope).
ALTER TABLE "FundingGoal" ADD CONSTRAINT "FundingGoal_one_scope_check" CHECK (("workId" IS NULL) <> ("accountId" IS NULL));

-- CreateIndex
CREATE INDEX "FundingGoal_accountId_order_idx" ON "FundingGoal"("accountId", "order");

-- AddForeignKey
ALTER TABLE "FundingGoal" ADD CONSTRAINT "FundingGoal_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
