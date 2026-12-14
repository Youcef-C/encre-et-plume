-- « A membership change affects the FUTURE — it never rewrites the past » (CLAUDE.md):
-- WorkCreator is RETIRED on removal / leaving, never deleted; GroupEvent is the append-only group history.
-- DropIndex
DROP INDEX "WorkCreator_accountId_idx";

-- AlterTable
ALTER TABLE "WorkCreator" ADD COLUMN     "retiredAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "GroupEvent" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "actorId" UUID,
    "subjectId" UUID,
    "kind" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GroupEvent_projectId_createdAt_idx" ON "GroupEvent"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "GroupEvent_actorId_idx" ON "GroupEvent"("actorId");

-- CreateIndex
CREATE INDEX "GroupEvent_subjectId_idx" ON "GroupEvent"("subjectId");

-- CreateIndex
CREATE INDEX "WorkCreator_accountId_retiredAt_idx" ON "WorkCreator"("accountId", "retiredAt");

-- AddForeignKey
ALTER TABLE "GroupEvent" ADD CONSTRAINT "GroupEvent_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupEvent" ADD CONSTRAINT "GroupEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupEvent" ADD CONSTRAINT "GroupEvent_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

