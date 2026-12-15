-- AD-9: per-contest jury (any role, contest-scoped rights), per-reviewer scores, public-vote weighting.
ALTER TABLE "Contest" ADD COLUMN "publicWeight" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "ContestReviewer" (
  "id" UUID NOT NULL,
  "contestId" UUID NOT NULL,
  "accountId" UUID NOT NULL,
  "addedById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ContestReviewer_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ContestReviewer_contestId_accountId_key" ON "ContestReviewer"("contestId", "accountId");
CREATE INDEX "ContestReviewer_accountId_idx" ON "ContestReviewer"("accountId");
CREATE INDEX "ContestReviewer_addedById_idx" ON "ContestReviewer"("addedById");
ALTER TABLE "ContestReviewer" ADD CONSTRAINT "ContestReviewer_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "Contest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContestReviewer" ADD CONSTRAINT "ContestReviewer_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContestReviewer" ADD CONSTRAINT "ContestReviewer_addedById_fkey" FOREIGN KEY ("addedById") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ContestEntryScore" (
  "id" UUID NOT NULL,
  "entryId" UUID NOT NULL,
  "reviewerId" UUID NOT NULL,
  "criterion" TEXT NOT NULL,
  "value" INTEGER NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ContestEntryScore_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ContestEntryScore_entryId_reviewerId_criterion_key" ON "ContestEntryScore"("entryId", "reviewerId", "criterion");
CREATE INDEX "ContestEntryScore_reviewerId_idx" ON "ContestEntryScore"("reviewerId");
ALTER TABLE "ContestEntryScore" ADD CONSTRAINT "ContestEntryScore_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "ContestEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContestEntryScore" ADD CONSTRAINT "ContestEntryScore_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
