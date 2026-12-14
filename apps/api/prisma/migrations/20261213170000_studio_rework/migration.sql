-- AlterTable
ALTER TABLE "Chapter" ADD COLUMN     "allowComments" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "allowOffline" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "coverImage" TEXT,
ADD COLUMN     "endNote" TEXT,
ADD COLUMN     "readingVersion" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Page" ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'simple';

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "altTitle" TEXT,
ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "rhythm" TEXT,
ADD COLUMN     "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "RelayEvent" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "pageId" UUID,
    "chapterId" UUID,
    "actorId" UUID,
    "toId" UUID,
    "kind" TEXT NOT NULL,
    "stage" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RelayEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RelayEvent_projectId_createdAt_idx" ON "RelayEvent"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "RelayEvent_pageId_idx" ON "RelayEvent"("pageId");

-- CreateIndex
CREATE INDEX "RelayEvent_chapterId_idx" ON "RelayEvent"("chapterId");

-- CreateIndex
CREATE INDEX "RelayEvent_actorId_idx" ON "RelayEvent"("actorId");

-- CreateIndex
CREATE INDEX "RelayEvent_toId_idx" ON "RelayEvent"("toId");

-- AddForeignKey
ALTER TABLE "RelayEvent" ADD CONSTRAINT "RelayEvent_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RelayEvent" ADD CONSTRAINT "RelayEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RelayEvent" ADD CONSTRAINT "RelayEvent_toId_fkey" FOREIGN KEY ("toId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

