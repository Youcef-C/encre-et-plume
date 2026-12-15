-- CS-9 / 5F « Exporter » and CS-12 « Dupliquer »: one row per background project job (an export file or
-- a duplicate), polled by the person who asked. Exports expire after PROJECT_EXPORT_TTL_DAYS (nightly sweep).

-- CreateTable
CREATE TABLE "ProjectJob" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "chapterId" UUID,
    "requestedById" UUID NOT NULL,
    "format" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "mediaId" UUID,
    "resultProjectId" UUID,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readyAt" TIMESTAMP(3),

    CONSTRAINT "ProjectJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProjectJob_mediaId_key" ON "ProjectJob"("mediaId");

-- CreateIndex
CREATE INDEX "ProjectJob_projectId_idx" ON "ProjectJob"("projectId");

-- CreateIndex
CREATE INDEX "ProjectJob_chapterId_idx" ON "ProjectJob"("chapterId");

-- CreateIndex
CREATE INDEX "ProjectJob_requestedById_status_idx" ON "ProjectJob"("requestedById", "status");

-- CreateIndex
CREATE INDEX "ProjectJob_resultProjectId_idx" ON "ProjectJob"("resultProjectId");

-- CreateIndex
CREATE INDEX "ProjectJob_createdAt_idx" ON "ProjectJob"("createdAt");

-- AddForeignKey
ALTER TABLE "ProjectJob" ADD CONSTRAINT "ProjectJob_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectJob" ADD CONSTRAINT "ProjectJob_chapterId_fkey" FOREIGN KEY ("chapterId") REFERENCES "Chapter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectJob" ADD CONSTRAINT "ProjectJob_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectJob" ADD CONSTRAINT "ProjectJob_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "Media"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectJob" ADD CONSTRAINT "ProjectJob_resultProjectId_fkey" FOREIGN KEY ("resultProjectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
