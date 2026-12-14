-- AlterTable
ALTER TABLE "Asset" ADD COLUMN     "chapterId" UUID,
ADD COLUMN     "kind" TEXT;

-- CreateIndex
CREATE INDEX "Asset_chapterId_idx" ON "Asset"("chapterId");

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_chapterId_fkey" FOREIGN KEY ("chapterId") REFERENCES "Chapter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

