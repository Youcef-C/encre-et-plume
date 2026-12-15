-- PUB-8: news articles ("Actualités") + the contest fields the « Concours lié » sidebar shows.
CREATE TYPE "ArticleCategory" AS ENUM ('concours', 'a_chaud', 'evenement');
CREATE TYPE "ArticleStatus" AS ENUM ('draft', 'pending_review', 'published');

ALTER TABLE "Contest" ADD COLUMN "theme" TEXT, ADD COLUMN "prizes" TEXT[] DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "Article" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "category" "ArticleCategory" NOT NULL,
    "body" TEXT NOT NULL,
    "excerpt" TEXT NOT NULL,
    "coverImage" TEXT,
    "readMinutes" INTEGER NOT NULL DEFAULT 1,
    "status" "ArticleStatus" NOT NULL DEFAULT 'draft',
    "authorId" UUID,
    "contestId" UUID,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Article_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Article_status_publishedAt_id_idx" ON "Article"("status", "publishedAt", "id");
CREATE INDEX "Article_status_category_publishedAt_id_idx" ON "Article"("status", "category", "publishedAt", "id");
CREATE INDEX "Article_authorId_idx" ON "Article"("authorId");
CREATE INDEX "Article_contestId_idx" ON "Article"("contestId");

ALTER TABLE "Article" ADD CONSTRAINT "Article_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Article" ADD CONSTRAINT "Article_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "Contest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
