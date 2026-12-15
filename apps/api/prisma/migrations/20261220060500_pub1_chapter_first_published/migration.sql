-- PUB-1 / CS-7: « was this chapter ever online? » survives an unpublish. firstPublishedAt is set at the first
-- go-live and never cleared (a chapter once read is a record: it is never hard-deleted); onlineAt is the real
-- go-live time of the current publication (a release held for rights counts when it actually went out), which
-- the 24 h unpublish lock reads. Backfilled from the release claim (announcedAt), else the release date.
ALTER TABLE "Chapter" ADD COLUMN "firstPublishedAt" TIMESTAMP(3), ADD COLUMN "onlineAt" TIMESTAMP(3);
UPDATE "Chapter" SET "firstPublishedAt" = COALESCE("announcedAt", "publishAt"), "onlineAt" = COALESCE("announcedAt", "publishAt")
  WHERE "status" = 'published';
UPDATE "Chapter" SET "firstPublishedAt" = "announcedAt" WHERE "firstPublishedAt" IS NULL AND "announcedAt" IS NOT NULL;
