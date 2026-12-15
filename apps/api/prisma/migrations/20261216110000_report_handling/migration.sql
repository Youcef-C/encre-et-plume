-- AD-2: report handling. Additive only.
ALTER TABLE "Report"
  ADD COLUMN "targetTitle" TEXT,
  ADD COLUMN "targetOwnerName" TEXT,
  ADD COLUMN "targetPath" TEXT,
  ADD COLUMN "resolvedById" UUID,
  ADD COLUMN "resolvedAt" TIMESTAMP(3),
  ADD COLUMN "resolutionAction" TEXT,
  ADD COLUMN "resolutionNote" TEXT;

CREATE INDEX "Report_resolvedById_idx" ON "Report"("resolvedById");
ALTER TABLE "Report" ADD CONSTRAINT "Report_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill the snapshot of reports filed before this migration.
UPDATE "Report" r SET "targetTitle" = w."title", "targetPath" = '/oeuvre/' || w."slug"
  FROM "Work" w WHERE r."targetType" = 'work' AND r."targetId" = w."id" AND r."targetTitle" IS NULL;
UPDATE "Report" r SET "targetTitle" = i."title", "targetOwnerName" = i."artistName", "targetPath" = '/illustration/' || i."id"
  FROM "Illustration" i WHERE r."targetType" = 'illustration' AND r."targetId" = i."id" AND r."targetTitle" IS NULL;
UPDATE "Report" r SET "targetTitle" = a."displayName", "targetPath" = '/' || a."profileSlug"
  FROM "Account" a WHERE r."targetType" = 'profile' AND r."targetId" = a."id" AND r."targetTitle" IS NULL;

CREATE TABLE "ReportAction" (
    "id" UUID NOT NULL,
    "reportId" UUID NOT NULL,
    "actorId" UUID,
    "action" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReportAction_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ReportAction_reportId_createdAt_idx" ON "ReportAction"("reportId", "createdAt");
CREATE INDEX "ReportAction_actorId_idx" ON "ReportAction"("actorId");
ALTER TABLE "ReportAction" ADD CONSTRAINT "ReportAction_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "Report"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReportAction" ADD CONSTRAINT "ReportAction_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
