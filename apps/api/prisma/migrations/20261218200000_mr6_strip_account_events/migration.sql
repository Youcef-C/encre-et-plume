-- MR-6 (fix round 1, RGPD): payout account events (Connect account.*, person.*, capability.*) stored before the
-- allowlist keep only what the ledger reads, like new ones (payment-events.service.ts storedEvent): the holder's
-- names, birth date, address, ID numbers, terms acceptance IP and browser, bank holder name go. Idempotent.
UPDATE "PaymentEvent"
SET "payload" = jsonb_strip_nulls(jsonb_build_object(
  'id', "payload"->'id',
  'type', "payload"->'type',
  'created', "payload"->'created',
  'account', "payload"->'account',
  'data', jsonb_build_object('object', jsonb_strip_nulls(jsonb_build_object(
    'id', "payload"#>'{data,object,id}',
    'object', "payload"#>'{data,object,object}',
    'payouts_enabled', "payload"#>'{data,object,payouts_enabled}',
    'charges_enabled', "payload"#>'{data,object,charges_enabled}'
  )))
))
WHERE "type" ~ '^(account|person|capability)\.';
