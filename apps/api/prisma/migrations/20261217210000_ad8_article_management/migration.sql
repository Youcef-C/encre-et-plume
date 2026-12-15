-- AD-8: article lifecycle (unpublished, scheduled, review), and the append-only edit history.
ALTER TYPE "ArticleStatus" ADD VALUE 'unpublished';

ALTER TABLE "Article"
  ADD COLUMN "scheduledAt" TIMESTAMP(3),
  ADD COLUMN "reviewedById" UUID,
  ADD COLUMN "rejectionReason" TEXT;

CREATE INDEX "Article_reviewedById_idx" ON "Article"("reviewedById");
CREATE INDEX "Article_status_scheduledAt_idx" ON "Article"("status", "scheduledAt");
ALTER TABLE "Article" ADD CONSTRAINT "Article_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ArticleEvent" (
    "id" UUID NOT NULL,
    "articleId" UUID NOT NULL,
    "articleTitle" TEXT NOT NULL,
    "actorId" UUID,
    "action" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArticleEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ArticleEvent_articleId_createdAt_idx" ON "ArticleEvent"("articleId", "createdAt");
CREATE INDEX "ArticleEvent_actorId_idx" ON "ArticleEvent"("actorId");
ALTER TABLE "ArticleEvent" ADD CONSTRAINT "ArticleEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
