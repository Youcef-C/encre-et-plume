-- CS-9 / CS-12 review: one job in flight per (person, project, chapter, format), held by the database so two
-- concurrent requests cannot both queue it (the service returns the twin on the unique violation). A chapterless
-- job (tome exports, duplicate, import) compares on the nil uuid, since NULLs never collide in a unique index.
-- Jobs left pending by a killed worker before this migration are failed first, so they cannot block the index.
UPDATE "ProjectJob" SET "status" = 'failed', "error" = 'Interrompu : relancez-le.'
WHERE "status" = 'pending' AND "createdAt" < now() - interval '30 minutes';

CREATE UNIQUE INDEX "ProjectJob_one_pending_key" ON "ProjectJob" (
  "requestedById", "projectId", COALESCE("chapterId", '00000000-0000-0000-0000-000000000000'::uuid), "format"
) WHERE "status" = 'pending';
