-- PE-6: one entry per rank in a contest, enforced by the database (concurrent saves cannot both win),
-- and the marker that results were announced (the sweep re-enqueues the ones that were not).
CREATE UNIQUE INDEX "ContestEntry_contestId_rank_key" ON "ContestEntry"("contestId", "rank") WHERE "rank" IS NOT NULL;
ALTER TABLE "Contest" ADD COLUMN "resultsAnnouncedAt" TIMESTAMP(3);
