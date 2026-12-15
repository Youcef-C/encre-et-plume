-- MR-5: « Revenus » reads subscriptions by scope and date: the overview's started / cancelled counts over the
-- last 30 days and the « Activité récente » cancellations over the last 90. Each range-scans its own index
-- instead of filtering every subscription of the scope.

-- CreateIndex
CREATE INDEX "Subscription_scope_scopeId_startedAt_idx" ON "Subscription"("scope", "scopeId", "startedAt");

-- CreateIndex
CREATE INDEX "Subscription_scope_scopeId_cancelledAt_idx" ON "Subscription"("scope", "scopeId", "cancelledAt");
