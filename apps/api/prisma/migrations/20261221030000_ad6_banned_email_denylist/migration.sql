-- AD-6 × F-14 (owner, 2026-12-15): no re-signup after a ban, even once the account is erased. The denylist keeps only a
-- keyed hash (HMAC-SHA256, EMAIL_DENYLIST_SECRET) of the normalised address, never the address. The account id lets an
-- unban (or a lifted appeal) remove it after the erasure too (the tombstone keeps its id); SET NULL keeps the entry if an
-- account row is ever hard-deleted. Bans older than this table are denylisted when such an account is erased.

-- CreateTable
CREATE TABLE "BannedEmail" (
    "id" UUID NOT NULL,
    "emailHash" TEXT NOT NULL,
    "accountId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BannedEmail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BannedEmail_emailHash_accountId_key" ON "BannedEmail"("emailHash", "accountId");
CREATE INDEX "BannedEmail_accountId_idx" ON "BannedEmail"("accountId");

-- AddForeignKey
ALTER TABLE "BannedEmail" ADD CONSTRAINT "BannedEmail_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
