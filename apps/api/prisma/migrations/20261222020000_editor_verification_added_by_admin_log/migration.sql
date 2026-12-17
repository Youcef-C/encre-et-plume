-- Task 26: an admin can add a publisher account (POST /admin/editor-accounts). That request row is born with
-- "decidedById" already set (the admin), then decided in the same transaction. The AD-10 insert trigger used to log
-- every request with the requester as actor, which wrote a request in the member's name that they never made. Now a
-- request inserted with "decidedById" is logged with the admin as actor and the member's account as target. A member's
-- own request ("decidedById" NULL) is logged exactly as before: the member as actor, no target.
CREATE OR REPLACE FUNCTION ep_log_editor_verification_insert() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(
    COALESCE(NEW."decidedById", NEW."accountId"), 'editor_verification_requested',
    CASE WHEN NEW."decidedById" IS NOT NULL THEN 'account' END,
    CASE WHEN NEW."decidedById" IS NOT NULL THEN NEW."accountId" END,
    NULL, NEW."createdAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
