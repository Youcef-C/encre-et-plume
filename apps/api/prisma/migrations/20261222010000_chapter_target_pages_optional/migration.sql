-- The planned page count is optional (owner 2026-12-17): drop the default, allow null. Existing values stay.
ALTER TABLE "Chapter" ALTER COLUMN "targetPages" DROP NOT NULL;
ALTER TABLE "Chapter" ALTER COLUMN "targetPages" DROP DEFAULT;
