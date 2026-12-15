-- F-16: the opaque unsubscribe key an opt-out e-mail carries instead of the account id (a keyed hash of the id,
-- set on the account's first opt-out e-mail). Unique: the one-click unsubscribe looks the account up by it.
ALTER TABLE "Account" ADD COLUMN "unsubscribeKey" TEXT;
CREATE UNIQUE INDEX "Account_unsubscribeKey_key" ON "Account"("unsubscribeKey");
