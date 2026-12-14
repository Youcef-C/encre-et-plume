-- PE-3: an editor's private talent shortlist.
CREATE TABLE "ShortlistEntry" (
    "id" UUID NOT NULL,
    "editorId" UUID NOT NULL,
    "talentId" UUID NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ShortlistEntry_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ShortlistEntry_editorId_talentId_key" ON "ShortlistEntry"("editorId", "talentId");
CREATE INDEX "ShortlistEntry_talentId_idx" ON "ShortlistEntry"("talentId");
ALTER TABLE "ShortlistEntry" ADD CONSTRAINT "ShortlistEntry_editorId_fkey" FOREIGN KEY ("editorId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ShortlistEntry" ADD CONSTRAINT "ShortlistEntry_talentId_fkey" FOREIGN KEY ("talentId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
