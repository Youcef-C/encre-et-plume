-- MC-3 Mode B: the kind/recipient CHECK must not block a parent delete. `Invitation.projectId` is ON DELETE SET NULL,
-- so requiring it on a join row would make deleting a project (a test teardown, a hard delete that skipped the
-- invitations) fail on the CHECK instead of orphaning the request. The service always sets it; an orphaned join row is
-- read by nobody. The direct rule (a named recipient) stays.
ALTER TABLE "Invitation" DROP CONSTRAINT "Invitation_kind_recipient_check";
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_kind_recipient_check"
  CHECK (("kind" = 'direct' AND "toUserId" IS NOT NULL) OR ("kind" = 'join' AND "toUserId" IS NULL));
