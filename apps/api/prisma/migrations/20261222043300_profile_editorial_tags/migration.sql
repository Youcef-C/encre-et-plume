-- Task 33: a publisher's own editorial line, read by the talent radar's « ligne éditoriale » score.
-- Empty by default: the radar keeps reading the profile tags until the publisher sets it (no data rewrite).
ALTER TABLE "Profile" ADD COLUMN "editorialTags" TEXT[] DEFAULT ARRAY[]::TEXT[];
