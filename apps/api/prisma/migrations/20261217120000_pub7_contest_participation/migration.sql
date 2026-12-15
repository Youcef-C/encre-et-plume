-- PUB-7: contest participation (additive).
ALTER TABLE "Contest" ADD COLUMN "description" TEXT, ADD COLUMN "rules" TEXT, ADD COLUMN "organizerId" UUID,
  ADD COLUMN "publicVoting" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "resultsPublishedAt" TIMESTAMP(3);
CREATE INDEX "Contest_organizerId_idx" ON "Contest"("organizerId");
ALTER TABLE "Contest" ADD CONSTRAINT "Contest_organizerId_fkey" FOREIGN KEY ("organizerId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ContestEntry" (
    "id" UUID NOT NULL,
    "contestId" UUID NOT NULL,
    "participantId" UUID NOT NULL,
    "workId" UUID,
    "illustrationId" UUID,
    "accepted" BOOLEAN NOT NULL DEFAULT true,
    "rank" INTEGER,
    "scores" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContestEntry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ContestEntry_one_submission" CHECK (("workId" IS NULL) <> ("illustrationId" IS NULL))
);
CREATE UNIQUE INDEX "ContestEntry_contestId_participantId_key" ON "ContestEntry"("contestId", "participantId");
CREATE INDEX "ContestEntry_participantId_idx" ON "ContestEntry"("participantId");
CREATE INDEX "ContestEntry_workId_idx" ON "ContestEntry"("workId");
CREATE INDEX "ContestEntry_illustrationId_idx" ON "ContestEntry"("illustrationId");
ALTER TABLE "ContestEntry" ADD CONSTRAINT "ContestEntry_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "Contest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContestEntry" ADD CONSTRAINT "ContestEntry_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ContestEntry" ADD CONSTRAINT "ContestEntry_workId_fkey" FOREIGN KEY ("workId") REFERENCES "Work"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContestEntry" ADD CONSTRAINT "ContestEntry_illustrationId_fkey" FOREIGN KEY ("illustrationId") REFERENCES "Illustration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ContestVote" (
    "id" UUID NOT NULL,
    "entryId" UUID NOT NULL,
    "voterId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContestVote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ContestVote_entryId_voterId_key" ON "ContestVote"("entryId", "voterId");
CREATE INDEX "ContestVote_voterId_idx" ON "ContestVote"("voterId");
ALTER TABLE "ContestVote" ADD CONSTRAINT "ContestVote_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "ContestEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContestVote" ADD CONSTRAINT "ContestVote_voterId_fkey" FOREIGN KEY ("voterId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ContestEntryComment" (
    "id" UUID NOT NULL,
    "entryId" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "visibleToApplicant" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContestEntryComment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ContestEntryComment_entryId_idx" ON "ContestEntryComment"("entryId");
ALTER TABLE "ContestEntryComment" ADD CONSTRAINT "ContestEntryComment_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "ContestEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;
