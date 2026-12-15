-- AD-6 × F-14, no ban oracle (fix round 1): sign-up and the e-mail change call an address taken when an account holds it
-- in its NORMAL FORM, so a case, space or Gmail variant of a live address answers the same « déjà utilisé » whether or
-- not that account is banned (a banned address answers it too). The normal form: trimmed, lower-cased; for gmail.com and
-- googlemail.com only, the local part without its dots and its +suffix, at gmail.com (ruling 2026-12-15). It MUST stay
-- identical to normaliseEmail() in apps/api/src/accounts/email-denylist.ts (a real-Postgres test checks them).
-- The stored address is untouched: login keeps its exact lookup, mixed-case addresses still sign in.
-- Not unique: existing rows may already share a normal form.
CREATE FUNCTION ep_email_key(e text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN substring(n from '@([^@]*)$') IN ('gmail.com', 'googlemail.com')
    THEN replace(split_part(substring(n from '^(.*)@[^@]*$'), '+', 1), '.', '') || '@gmail.com'
    ELSE n END
  FROM (SELECT lower(btrim(e)) AS n) s
$$;

CREATE INDEX "Account_email_key_idx" ON "Account" (ep_email_key("email"));
