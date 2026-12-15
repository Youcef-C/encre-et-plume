-- AlterTable
ALTER TABLE "Chapter" ADD COLUMN     "holderId" UUID,
ADD COLUMN     "stage" TEXT NOT NULL DEFAULT 'plan',
ADD COLUMN     "targetChars" INTEGER NOT NULL DEFAULT 5000;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "targetChars" INTEGER;

-- CreateIndex
CREATE INDEX "Chapter_holderId_idx" ON "Chapter"("holderId");

-- AddForeignKey
ALTER TABLE "Chapter" ADD CONSTRAINT "Chapter_holderId_fkey" FOREIGN KEY ("holderId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

