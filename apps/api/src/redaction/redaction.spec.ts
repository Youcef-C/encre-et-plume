import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { PUBLIC_CONTENT } from '../moderation/visibility';
import { RedactionController } from './redaction.controller';
import { RedactionService } from './redaction.service';

describe('PE-7 editorial desk', () => {
  it('is open to the maintainer role only', () => {
    expect(Reflect.getMetadata(ROLES_KEY, RedactionController)).toEqual(['maintainer']);
  });

  it.each(['admin', 'utilisateur', 'editor'])('RolesGuard answers 403 for %s and lets the maintainer through', async (role) => {
    const ctx = {
      getHandler: () => RedactionController.prototype.overview,
      getClass: () => RedactionController,
      switchToHttp: () => ({ getRequest: () => ({ accountId: 'a' }) }),
    } as unknown as ExecutionContext;
    const guard = (r: string) => new RolesGuard(new Reflector(), { account: { findUniqueOrThrow: jest.fn().mockResolvedValue({ role: r, verified: true }) } } as never);
    await expect(guard(role).canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(guard('maintainer').canActivate(ctx)).resolves.toBe(true);
  });

  it('counts public works through the visibility rule, the week window and the revoked ones apart', async () => {
    const work = { count: jest.fn().mockResolvedValueOnce(40).mockResolvedValueOnce(3).mockResolvedValueOnce(2) };
    const prisma = { report: { count: jest.fn().mockResolvedValue(5) }, work };
    const now = new Date('2026-12-15T10:00:00Z');
    const out = await new RedactionService(prisma as never).overview(now);
    expect(out).toEqual({ reportsQueued: 5, worksPublic: 40, worksNewThisWeek: 3, worksRevoked: 2 });
    expect(prisma.report.count).toHaveBeenCalledWith({ where: { status: { in: ['queued', 'reviewing'] } } });
    expect(work.count).toHaveBeenNthCalledWith(1, { where: PUBLIC_CONTENT });
    expect(work.count).toHaveBeenNthCalledWith(2, { where: { ...PUBLIC_CONTENT, publishedAt: { gte: new Date('2026-12-08T10:00:00Z') } } });
    expect(work.count).toHaveBeenNthCalledWith(3, { where: { publishedAt: { not: null }, moderationStatus: { not: 'visible' } } });
  });
});
