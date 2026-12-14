-- PE-6: the organizer's brief on Contest, and an append-only audit of decisions on entries.
ALTER TABLE "Contest"
  ADD COLUMN "contentTypes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "genres" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "level" TEXT NOT NULL DEFAULT 'ouvert',
  ADD COLUMN "participation" TEXT NOT NULL DEFAULT 'solo',
  ADD COLUMN "maxTeamSize" INTEGER,
  ADD COLUMN "startAt" TIMESTAMP(3),
  ADD COLUMN "resultsAt" TIMESTAMP(3),
  ADD COLUMN "winnerCount" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "judgingCriteria" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "scoreScale" INTEGER NOT NULL DEFAULT 10;

CREATE TABLE "ContestEntryAudit" (
  "id" UUID NOT NULL,
  "contestId" UUID NOT NULL,
  "entryId" UUID,
  "actorId" UUID NOT NULL,
  "action" TEXT NOT NULL,
  "detail" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ContestEntryAudit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ContestEntryAudit_contestId_createdAt_idx" ON "ContestEntryAudit"("contestId", "createdAt");
CREATE INDEX "ContestEntryAudit_entryId_idx" ON "ContestEntryAudit"("entryId");
CREATE INDEX "ContestEntryAudit_actorId_idx" ON "ContestEntryAudit"("actorId");
ALTER TABLE "ContestEntryAudit" ADD CONSTRAINT "ContestEntryAudit_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "Contest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContestEntryAudit" ADD CONSTRAINT "ContestEntryAudit_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
