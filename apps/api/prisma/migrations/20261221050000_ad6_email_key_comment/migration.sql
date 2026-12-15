-- AD-6 fix round 2: the assumptions of the SQL normaliser, on the function itself (its migration 20261221040000 is
-- already applied, so it is not edited). Must stay identical to normaliseEmail() in apps/api/src/accounts/email-denylist.ts.
COMMENT ON FUNCTION ep_email_key(text) IS
  'Normal form of an e-mail address (AD-6): lower(btrim(e)); for gmail.com and googlemail.com, the local part without dots and +suffix at gmail.com. Same as normaliseEmail() in apps/api/src/accounts/email-denylist.ts. btrim strips ASCII spaces only (JS trim strips all Unicode spaces; IsEmail refuses whitespace, so addresses hold none). lower folds non-ASCII letters only under a UTF-8 LC_CTYPE: the production database must use one (en_US.UTF-8, C.UTF-8...), else a non-ASCII variant escapes the taken check.';
