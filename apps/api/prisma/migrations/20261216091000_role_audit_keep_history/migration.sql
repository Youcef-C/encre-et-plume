-- AD-1: the audit trail must survive a hard account delete (append-only history).
ALTER TABLE "RoleChangeAudit" DROP CONSTRAINT "RoleChangeAudit_userId_fkey";
ALTER TABLE "RoleChangeAudit" ALTER COLUMN "userId" DROP NOT NULL;
ALTER TABLE "RoleChangeAudit" ADD CONSTRAINT "RoleChangeAudit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
