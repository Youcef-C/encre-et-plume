-- MR-7 fix round 1: a receipt is FROZEN when issued (the issuer, what it paid for with the names of that day, the link
-- to the legal notice are copied onto the Payment; amounts and VAT already were), and a refund never edits it: each
-- settled refund gets its own credit note (« avoir ») on a gap-free sequence of its own (ReceiptCounter row 2).

ALTER TABLE "Payment" ADD COLUMN "description" TEXT;
ALTER TABLE "Payment" ADD COLUMN "issuer" TEXT;
ALTER TABLE "Payment" ADD COLUMN "legalUrl" TEXT;

-- The payments issued before: frozen with what is known now (names of today; no link: none was recorded).
UPDATE "Payment" p SET
  "description" = CASE WHEN p.kind = 'donation' THEN 'Don' WHEN t.name IS NOT NULL THEN 'Abonnement, palier ' || t.name ELSE 'Abonnement' END
    || COALESCE(' : ' || COALESCE(w.title, a."displayName"), ''),
  "issuer" = E'Encre & Plume, service édité par CAPELLA SE - FZCO\nIFZA Business Park, DDP, PO Box 342001, Dubaï, Émirats arabes unis'
FROM "Payment" p2
LEFT JOIN "SupportTier" t ON t.id = p2."tierId"
LEFT JOIN "Work" w ON p2.scope = 'project' AND w.id = p2."scopeId"
LEFT JOIN "Account" a ON p2.scope = 'profile' AND a.id = p2."scopeId"
WHERE p2.id = p.id;

ALTER TABLE "Payment" ALTER COLUMN "description" SET NOT NULL;
ALTER TABLE "Payment" ALTER COLUMN "issuer" SET NOT NULL;

-- Credit notes.
ALTER TABLE "Refund" ADD COLUMN "creditNoteNumber" INTEGER;
CREATE UNIQUE INDEX "Refund_creditNoteNumber_key" ON "Refund"("creditNoteNumber");
INSERT INTO "ReceiptCounter" ("id", "value") VALUES (2, 0);
WITH numbered AS (
  SELECT id, ROW_NUMBER() OVER (ORDER BY "settledAt", id) AS n FROM "Refund" WHERE status = 'succeeded'
)
UPDATE "Refund" r SET "creditNoteNumber" = numbered.n FROM numbered WHERE numbered.id = r.id;
UPDATE "ReceiptCounter" SET value = (SELECT count(*) FROM "Refund" WHERE status = 'succeeded') WHERE id = 2;
-- A settled refund has its credit note.
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_credit_note_check" CHECK ("status" <> 'succeeded' OR "creditNoteNumber" IS NOT NULL);

-- The seeds' backfill freezes what it issues too (the issuer and the legal notice's URL are the caller's).
DROP FUNCTION ep_payments_from_earnings();
CREATE FUNCTION ep_payments_from_earnings(issuer text, legal_url text) RETURNS integer AS $$
  WITH todo AS (
    SELECT e.id, e.kind, e.scope, e."scopeId", e."tierId", e."amountCents", e.currency, e."providerRef", e."earnedAt",
      COALESCE(e."subscriptionId", e."donationId") AS "refId", COALESCE(s."supporterId", d."donorId") AS "payerId",
      CASE WHEN d."providerRef" LIKE 'pi\_%' THEN d."providerRef" END AS pi,
      CASE WHEN e.kind = 'donation' THEN 'Don' WHEN t.name IS NOT NULL THEN 'Abonnement, palier ' || t.name ELSE 'Abonnement' END
        || COALESCE(' : ' || COALESCE(w.title, a."displayName"), '') AS description,
      ROW_NUMBER() OVER (ORDER BY e."earnedAt", e.id) AS n
    FROM "Earning" e
    LEFT JOIN "Subscription" s ON s.id = e."subscriptionId"
    LEFT JOIN "Donation" d ON d.id = e."donationId"
    LEFT JOIN "SupportTier" t ON t.id = e."tierId"
    LEFT JOIN "Work" w ON e.scope = 'project' AND w.id = e."scopeId"
    LEFT JOIN "Account" a ON e.scope = 'profile' AND a.id = e."scopeId"
    WHERE e."reversesId" IS NULL
      AND e."amountCents" > 0
      AND COALESCE(s."supporterId", d."donorId") IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "Payment" p WHERE p."providerRef" = e."providerRef")
  ), counter AS (
    SELECT value FROM "ReceiptCounter" WHERE id = 1 FOR UPDATE
  ), ins AS (
    INSERT INTO "Payment" ("id", "payerId", "kind", "refId", "scope", "scopeId", "tierId", "amountCents", "currency", "status",
      "receiptNumber", "providerRef", "paymentIntentRef", "earningId", "paidAt", "createdAt", "description", "issuer", "legalUrl")
    SELECT ep_uuid_v7(), t."payerId", t.kind, t."refId", t.scope, t."scopeId", t."tierId", t."amountCents", t.currency, 'paid',
      c.value + t.n, t."providerRef", t.pi, t.id, t."earnedAt", t."earnedAt", t.description, issuer, legal_url
    FROM todo t CROSS JOIN counter c
    RETURNING 1
  )
  UPDATE "ReceiptCounter" SET value = value + (SELECT count(*) FROM ins) WHERE id = 1 RETURNING (SELECT count(*) FROM ins)::integer;
$$ LANGUAGE sql VOLATILE;
