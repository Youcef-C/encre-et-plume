-- PE-1 / P22 « Votre vitrine »: an editor's own three picks (null = the platform's curated ones, as before).
ALTER TABLE "EditorPick" ADD COLUMN "editorId" UUID;
ALTER TABLE "EditorPick" ADD CONSTRAINT "EditorPick_editorId_fkey" FOREIGN KEY ("editorId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "EditorPick_editorId_order_idx" ON "EditorPick"("editorId", "order");
