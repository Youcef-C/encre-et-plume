-- PUB-3: reviews get a moderation state, an update stamp, one-per-person, FK to Account. Additive only.
CREATE TYPE "ReviewStatus" AS ENUM ('visible', 'hidden', 'deleted');
ALTER TABLE "Review" ADD COLUMN "status" "ReviewStatus" NOT NULL DEFAULT 'visible',
  ADD COLUMN "moderatedById" UUID,
  ADD COLUMN "moderatedAt" TIMESTAMP(3),
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "Review" SET "status" = 'hidden' WHERE "hidden";
CREATE UNIQUE INDEX "Review_workId_authorId_key" ON "Review"("workId", "authorId");
CREATE INDEX "Review_workId_id_idx" ON "Review"("workId", "id");
CREATE INDEX "Review_authorId_idx" ON "Review"("authorId");
CREATE INDEX "Review_moderatedById_idx" ON "Review"("moderatedById");
ALTER TABLE "Review" ADD CONSTRAINT "Review_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Review" ADD CONSTRAINT "Review_moderatedById_fkey" FOREIGN KEY ("moderatedById") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TYPE "ReportTargetType" ADD VALUE 'review';
