-- PE-4: contract proposals (editor to talent) and their append-only status history.
CREATE TABLE "ContractProposal" (
    "id" UUID NOT NULL,
    "editorId" UUID NOT NULL,
    "talentId" UUID NOT NULL,
    "houseName" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "contractType" TEXT NOT NULL,
    "amountCents" INTEGER,
    "royaltyBps" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'eur',
    "message" TEXT,
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "signedAt" TIMESTAMP(3),
    CONSTRAINT "ContractProposal_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ContractProposal_editorId_createdAt_idx" ON "ContractProposal"("editorId", "createdAt");
CREATE INDEX "ContractProposal_talentId_createdAt_idx" ON "ContractProposal"("talentId", "createdAt");
-- One open proposal per editor and talent: a duplicate (or a double submit) is a 409, not a second offer.
CREATE UNIQUE INDEX "ContractProposal_one_open_per_pair_key" ON "ContractProposal"("editorId", "talentId") WHERE "status" IN ('proposed', 'negotiation');
ALTER TABLE "ContractProposal" ADD CONSTRAINT "ContractProposal_editorId_fkey" FOREIGN KEY ("editorId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ContractProposal" ADD CONSTRAINT "ContractProposal_talentId_fkey" FOREIGN KEY ("talentId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ContractEvent" (
    "id" UUID NOT NULL,
    "contractId" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "actorId" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContractEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ContractEvent_contractId_at_idx" ON "ContractEvent"("contractId", "at");
CREATE INDEX "ContractEvent_actorId_idx" ON "ContractEvent"("actorId");
ALTER TABLE "ContractEvent" ADD CONSTRAINT "ContractEvent_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "ContractProposal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ContractEvent" ADD CONSTRAINT "ContractEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
