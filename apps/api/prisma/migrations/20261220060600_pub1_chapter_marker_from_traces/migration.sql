-- PUB-1, defense in depth: a chapter someone read, commented on or reacted to was online, whatever its status now.
-- Completes the 20261220060500 backfill (which read the release claim and the status only).
UPDATE "Chapter" c SET "firstPublishedAt" = COALESCE(c."announcedAt", c."publishAt")
WHERE c."firstPublishedAt" IS NULL AND (
  EXISTS (SELECT 1 FROM "ReadingProgress" r WHERE r."chapterId" = c."id")
  OR EXISTS (SELECT 1 FROM "Comment" m WHERE m."targetType" = 'chapter' AND m."targetId" = c."id")
  OR EXISTS (SELECT 1 FROM "Reaction" x WHERE x."targetType" = 'chapter' AND x."targetId" = c."id")
);
