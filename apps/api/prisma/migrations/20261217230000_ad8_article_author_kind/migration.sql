-- AD-8 follow-up: who wrote an article is fixed at creation, so a later role change on the author's account never
-- turns an editor's article into a staff one (which would skip the admin approval) or the reverse.
CREATE TYPE "ArticleAuthorKind" AS ENUM ('staff', 'editor');
ALTER TABLE "Article" ADD COLUMN "authorKind" "ArticleAuthorKind" NOT NULL DEFAULT 'staff';

-- Backfill: an editor wrote it if the author is an editor today, or the article ever went through the editor lane.
UPDATE "Article" a SET "authorKind" = 'editor'
WHERE a."status" = 'pending_review'
   OR EXISTS (SELECT 1 FROM "Account" acc WHERE acc."id" = a."authorId" AND acc."role" = 'editor')
   OR EXISTS (SELECT 1 FROM "ArticleEvent" e WHERE e."articleId" = a."id" AND e."action" IN ('submit', 'approve', 'reject'));
