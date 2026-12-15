-- MC-10: « Signaler ce message ». Postgres forbids adding AND using an enum value in one transaction:
-- this migration only adds the value.
ALTER TYPE "ReportTargetType" ADD VALUE 'message';
