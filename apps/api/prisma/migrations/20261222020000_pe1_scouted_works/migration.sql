-- Task 24 (PE-1): a publisher's « À repérer » list, one row per (publisher account, work).
CREATE TABLE "ScoutedWork" (
    "id" UUID NOT NULL,
    "editorId" UUID NOT NULL,
    "workId" UUID NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ScoutedWork_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ScoutedWork_editorId_workId_key" ON "ScoutedWork"("editorId", "workId");
CREATE INDEX "ScoutedWork_editorId_addedAt_idx" ON "ScoutedWork"("editorId", "addedAt");
CREATE INDEX "ScoutedWork_workId_idx" ON "ScoutedWork"("workId");
ALTER TABLE "ScoutedWork" ADD CONSTRAINT "ScoutedWork_editorId_fkey" FOREIGN KEY ("editorId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ScoutedWork" ADD CONSTRAINT "ScoutedWork_workId_fkey" FOREIGN KEY ("workId") REFERENCES "Work"("id") ON DELETE CASCADE ON UPDATE CASCADE;
