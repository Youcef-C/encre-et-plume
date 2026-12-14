-- PUB-7 fix: a contest has a draft state (publishedAt null), and one work/illustration enters a contest once.
ALTER TABLE "Contest" ADD COLUMN "publishedAt" TIMESTAMP(3);
UPDATE "Contest" SET "publishedAt" = "createdAt";
CREATE UNIQUE INDEX "ContestEntry_contestId_workId_key" ON "ContestEntry"("contestId", "workId");
CREATE UNIQUE INDEX "ContestEntry_contestId_illustrationId_key" ON "ContestEntry"("contestId", "illustrationId");
