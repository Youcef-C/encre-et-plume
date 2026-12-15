-- DR-3: a reader's own settings for one work; « Masquer cette série » first. Additive.
CREATE TABLE "WorkPreference" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "workId" UUID NOT NULL,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkPreference_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WorkPreference_accountId_workId_key" ON "WorkPreference"("accountId", "workId");
CREATE INDEX "WorkPreference_workId_idx" ON "WorkPreference"("workId");

ALTER TABLE "WorkPreference" ADD CONSTRAINT "WorkPreference_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkPreference" ADD CONSTRAINT "WorkPreference_workId_fkey" FOREIGN KEY ("workId") REFERENCES "Work"("id") ON DELETE CASCADE ON UPDATE CASCADE;
