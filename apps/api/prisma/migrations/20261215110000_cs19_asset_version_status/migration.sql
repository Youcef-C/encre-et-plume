-- CS-19 « Fusion des versions »: a version is proposed or integrated. Additive; the DEFAULT backfills
-- every existing row to integree (the chain as it stands today is entirely integrated).
CREATE TYPE "AssetVersionStatus" AS ENUM ('proposee', 'integree');
ALTER TABLE "AssetVersion" ADD COLUMN "status" "AssetVersionStatus" NOT NULL DEFAULT 'integree';
