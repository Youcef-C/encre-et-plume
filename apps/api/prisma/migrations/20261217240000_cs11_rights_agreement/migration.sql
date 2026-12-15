-- CS-11: collaboration rights & licensing agreement (append-only versions + per-member consents), and the link from a
-- publisher contract to the title it binds, with one signature row per co-author.
CREATE TYPE "RightsOwnership" AS ENUM ('equal', 'by_revenue_share', 'sole');

CREATE TABLE "RightsAgreement" (
    "id" UUID NOT NULL,
    "workId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "ownershipModel" "RightsOwnership" NOT NULL,
    "soleOwnerId" UUID,
    "clauses" JSONB NOT NULL,
    "notes" TEXT,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RightsAgreement_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RightsAgreement_workId_version_key" ON "RightsAgreement"("workId", "version");
CREATE INDEX "RightsAgreement_soleOwnerId_idx" ON "RightsAgreement"("soleOwnerId");
CREATE INDEX "RightsAgreement_createdById_idx" ON "RightsAgreement"("createdById");
ALTER TABLE "RightsAgreement" ADD CONSTRAINT "RightsAgreement_workId_fkey" FOREIGN KEY ("workId") REFERENCES "Work"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RightsAgreement" ADD CONSTRAINT "RightsAgreement_soleOwnerId_fkey" FOREIGN KEY ("soleOwnerId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RightsAgreement" ADD CONSTRAINT "RightsAgreement_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "RightsConsent" (
    "id" UUID NOT NULL,
    "agreementId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "agreementVersion" INTEGER NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RightsConsent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RightsConsent_agreementId_accountId_key" ON "RightsConsent"("agreementId", "accountId");
CREATE INDEX "RightsConsent_accountId_idx" ON "RightsConsent"("accountId");
ALTER TABLE "RightsConsent" ADD CONSTRAINT "RightsConsent_agreementId_fkey" FOREIGN KEY ("agreementId") REFERENCES "RightsAgreement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RightsConsent" ADD CONSTRAINT "RightsConsent_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ContractProposal" ADD COLUMN "workId" UUID;
CREATE INDEX "ContractProposal_workId_idx" ON "ContractProposal"("workId");
ALTER TABLE "ContractProposal" ADD CONSTRAINT "ContractProposal_workId_fkey" FOREIGN KEY ("workId") REFERENCES "Work"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ContractSignature" (
    "id" UUID NOT NULL,
    "contractId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "signedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContractSignature_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ContractSignature_contractId_accountId_key" ON "ContractSignature"("contractId", "accountId");
CREATE INDEX "ContractSignature_accountId_idx" ON "ContractSignature"("accountId");
ALTER TABLE "ContractSignature" ADD CONSTRAINT "ContractSignature_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "ContractProposal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ContractSignature" ADD CONSTRAINT "ContractSignature_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
