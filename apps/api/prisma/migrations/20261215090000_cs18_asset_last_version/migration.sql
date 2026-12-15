-- CS-18: durable high-water mark of an asset's version numbers. Never decremented: deleting a version
-- must not let its number be reused (corrections and handoff pins key on the bare number).
ALTER TABLE "Asset" ADD COLUMN "lastVersion" INTEGER NOT NULL DEFAULT 1;
UPDATE "Asset" a SET "lastVersion" = GREATEST(a."currentVersion", COALESCE((SELECT MAX(v."version") FROM "AssetVersion" v WHERE v."assetId" = a."id"), 1));
