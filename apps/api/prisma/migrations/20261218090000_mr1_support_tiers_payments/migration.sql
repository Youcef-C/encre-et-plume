-- MR-1: support tiers, subscriptions, the payments seam (raw provider events) and the earnings ledger
-- with append-only revenue-split versions (CS-10 « revenue is attributed when earned »).

-- AlterEnum
ALTER TYPE "NotifType" ADD VALUE 'support';

-- CreateTable
CREATE TABLE "SupportTier" (
    "id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "priceCents" INTEGER NOT NULL,
    "perks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "popular" BOOLEAN NOT NULL DEFAULT false,
    "order" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportTier_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SupportTier_priceCents_check" CHECK ("priceCents" > 0)
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" UUID NOT NULL,
    "supporterId" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" UUID NOT NULL,
    "tierId" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "providerRef" TEXT,
    "startedAt" TIMESTAMP(3),
    "currentPeriodEnd" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentEvent" (
    "id" UUID NOT NULL,
    "eventId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "PaymentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RevenueSplit" (
    "id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "shares" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RevenueSplit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Earning" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" UUID NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'eur',
    "earnedAt" TIMESTAMP(3) NOT NULL,
    "providerRef" TEXT NOT NULL,
    "subscriptionId" UUID,
    "splitId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Earning_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupportTier_scope_scopeId_order_idx" ON "SupportTier"("scope", "scopeId", "order");

-- CreateIndex
CREATE INDEX "Subscription_supporterId_scope_scopeId_idx" ON "Subscription"("supporterId", "scope", "scopeId");

-- CreateIndex
CREATE INDEX "Subscription_tierId_status_idx" ON "Subscription"("tierId", "status");

-- CreateIndex
CREATE INDEX "Subscription_scope_scopeId_status_idx" ON "Subscription"("scope", "scopeId", "status");

-- MR-1 business rule: a supporter holds at most ONE active subscription per scope (changing tier is an
-- upgrade/downgrade of that row, MR-4). Partial index: Prisma cannot express it, the database enforces it.
CREATE UNIQUE INDEX "Subscription_one_active_per_scope_key" ON "Subscription"("supporterId", "scope", "scopeId") WHERE "status" = 'active';

-- CreateIndex
CREATE UNIQUE INDEX "PaymentEvent_eventId_key" ON "PaymentEvent"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "RevenueSplit_scope_scopeId_version_key" ON "RevenueSplit"("scope", "scopeId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Earning_providerRef_key" ON "Earning"("providerRef");

-- CreateIndex
CREATE INDEX "Earning_scope_scopeId_earnedAt_idx" ON "Earning"("scope", "scopeId", "earnedAt");

-- CreateIndex
CREATE INDEX "Earning_subscriptionId_idx" ON "Earning"("subscriptionId");

-- CreateIndex
CREATE INDEX "Earning_splitId_idx" ON "Earning"("splitId");

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_supporterId_fkey" FOREIGN KEY ("supporterId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_tierId_fkey" FOREIGN KEY ("tierId") REFERENCES "SupportTier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Earning" ADD CONSTRAINT "Earning_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Earning" ADD CONSTRAINT "Earning_splitId_fkey" FOREIGN KEY ("splitId") REFERENCES "RevenueSplit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
