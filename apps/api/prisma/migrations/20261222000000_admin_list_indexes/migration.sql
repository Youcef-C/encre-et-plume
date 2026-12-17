-- AD-1: admin user list (default sort, role filter and sort).
CREATE INDEX "Account_createdAt_idx" ON "Account"("createdAt");
CREATE INDEX "Account_role_idx" ON "Account"("role");
