-- CS-19, owner decision 2026-12-15 (Q3): a file linked to a card by a member without « Fusion » is a PROPOSED
-- link, kept out of AssetPageLink until a Fusion holder integrates it. Additive: a new table only.
-- CreateTable
CREATE TABLE "AssetLinkProposal" (
    "id" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "pageId" UUID NOT NULL,
    "type" "AssetType",
    "proposedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssetLinkProposal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssetLinkProposal_pageId_idx" ON "AssetLinkProposal"("pageId");

-- CreateIndex
CREATE INDEX "AssetLinkProposal_proposedById_idx" ON "AssetLinkProposal"("proposedById");

-- CreateIndex
CREATE UNIQUE INDEX "AssetLinkProposal_assetId_pageId_key" ON "AssetLinkProposal"("assetId", "pageId");

-- AddForeignKey
ALTER TABLE "AssetLinkProposal" ADD CONSTRAINT "AssetLinkProposal_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetLinkProposal" ADD CONSTRAINT "AssetLinkProposal_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetLinkProposal" ADD CONSTRAINT "AssetLinkProposal_proposedById_fkey" FOREIGN KEY ("proposedById") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

