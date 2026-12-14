-- DR-15: explicit follow of a work's releases. Additive.
CREATE TABLE "ReleaseFollow" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "workId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReleaseFollow_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ReleaseFollow_accountId_workId_key" ON "ReleaseFollow"("accountId", "workId");
CREATE INDEX "ReleaseFollow_workId_idx" ON "ReleaseFollow"("workId");

ALTER TABLE "ReleaseFollow" ADD CONSTRAINT "ReleaseFollow_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReleaseFollow" ADD CONSTRAINT "ReleaseFollow_workId_fkey" FOREIGN KEY ("workId") REFERENCES "Work"("id") ON DELETE CASCADE ON UPDATE CASCADE;
