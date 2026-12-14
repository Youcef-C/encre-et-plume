-- CS-11: the licence clauses a work's group withdrew, so every surface that promotes a work or shows it to editors
-- filters on one column (like the moderation status) instead of re-deriving the latest agreement version.
ALTER TABLE "Work" ADD COLUMN "rightsOptOuts" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Backfill from each work's latest agreement version: the clauses it sets to false.
UPDATE "Work" w SET "rightsOptOuts" = ARRAY(SELECT c.key FROM jsonb_each(ra."clauses") c WHERE c.value = 'false'::jsonb ORDER BY c.key)
FROM (SELECT DISTINCT ON ("workId") "workId", "clauses" FROM "RightsAgreement" ORDER BY "workId", "version" DESC) ra
WHERE ra."workId" = w."id";
