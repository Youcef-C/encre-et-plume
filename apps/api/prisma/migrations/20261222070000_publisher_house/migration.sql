-- Task 35 « Ma maison »: a verified publisher's house, its logo media kind, and a backfill from the approved requests.

-- The logo goes through the F-10 presigned upload under its own kind (never `avatar`: setting an avatar deletes the
-- owner's other avatar media). Not used below, so it may be added in this migration's transaction.
ALTER TYPE "MediaKind" ADD VALUE 'house_logo';

CREATE TABLE "PublisherHouse" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "website" TEXT,
    "description" VARCHAR(600),
    "logoUrl" TEXT,
    "pendingName" TEXT,
    "pendingNameAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublisherHouse_pkey" PRIMARY KEY ("id")
);

-- One house per account; this unique index is also the foreign key's index.
CREATE UNIQUE INDEX "PublisherHouse_accountId_key" ON "PublisherHouse"("accountId");

ALTER TABLE "PublisherHouse" ADD CONSTRAINT "PublisherHouse_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: one row per live publisher account with an approved request, named and linked from its latest approval.
INSERT INTO "PublisherHouse" ("id", "accountId", "name", "website", "updatedAt")
SELECT DISTINCT ON (r."accountId") ep_uuid_v7(), r."accountId", r."houseName", r."website", CURRENT_TIMESTAMP
FROM "EditorVerificationRequest" r
JOIN "Account" a ON a."id" = r."accountId"
WHERE r."status" = 'approved' AND a."role" = 'editor' AND a."deletedAt" IS NULL
ORDER BY r."accountId", r."decidedAt" DESC NULLS LAST, r."createdAt" DESC
ON CONFLICT ("accountId") DO NOTHING;
