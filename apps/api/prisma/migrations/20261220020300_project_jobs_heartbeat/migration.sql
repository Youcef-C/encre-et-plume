-- CS-9 / CS-12 review: a job's silence counts from its last heartbeat (set when the worker starts it, then every
-- few minutes while it runs), not from the request, so a long export is never taken for a dead one.
ALTER TABLE "ProjectJob" ADD COLUMN "heartbeatAt" TIMESTAMP(3);
