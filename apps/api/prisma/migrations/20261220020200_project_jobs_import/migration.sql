-- CS-12 « Importer » off the request path: the job carries its input (the uploaded planches, in order) and the
-- client's idempotency key, unique per person, so a retried request returns the same job, never a second project.
ALTER TABLE "ProjectJob" ADD COLUMN "input" JSONB, ADD COLUMN "idempotencyKey" TEXT;

CREATE UNIQUE INDEX "ProjectJob_requestedById_idempotencyKey_key" ON "ProjectJob"("requestedById", "idempotencyKey");
