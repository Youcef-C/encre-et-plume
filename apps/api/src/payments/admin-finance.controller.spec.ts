/**
 * AD-12: every « Finances » route is ADMIN ONLY (the rédaction staff is excluded from financial data), the role re-read
 * from the database; the bodies are validated at the trust boundary (a motif, an idempotency key, a non-zero amount).
 */
import 'reflect-metadata';
import { ForbiddenException, ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { AdminFinanceController } from './admin-finance.controller';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { BalanceAdjustmentDto, DenyRefundRequestDto, FinanceReasonDto, FinanceTransactionsQueryDto } from './dto/admin-finance.dto';

const handlers = Object.getOwnPropertyNames(AdminFinanceController.prototype).filter((n) => n !== 'constructor');
const KEY = '0193c0de-0000-7000-8000-000000000001';

function contextFor(handler: string) {
  const req = { accountId: 'acc-1' };
  return {
    getHandler: () => (AdminFinanceController.prototype as unknown as Record<string, () => void>)[handler],
    getClass: () => AdminFinanceController,
    switchToHttp: () => ({ getRequest: () => req }),
  } as never;
}

describe('AD-12 AdminFinanceController: admin only', () => {
  it('the whole controller sits behind the session and the role guard', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AdminFinanceController)).toEqual([SessionGuard, RolesGuard]);
    expect(handlers.length).toBeGreaterThanOrEqual(18);
  });

  it.each(handlers)('%s: an admin passes, a maintainer, an editor or a member is refused (role read from the database)', async (handler) => {
    const prisma = { account: { findUniqueOrThrow: jest.fn() } };
    const guard = new RolesGuard(new Reflector(), prisma as never);
    prisma.account.findUniqueOrThrow.mockResolvedValue({ role: 'admin', verified: false });
    await expect(guard.canActivate(contextFor(handler))).resolves.toBe(true);
    for (const role of ['maintainer', 'editor', 'utilisateur']) {
      prisma.account.findUniqueOrThrow.mockResolvedValue({ role, verified: true });
      await expect(guard.canActivate(contextFor(handler))).rejects.toBeInstanceOf(ForbiddenException);
    }
  });
});

describe('AD-12 bodies and queries', () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const check = (metatype: new () => object, value: object, type: 'body' | 'query' = 'body') => pipe.transform(value, { type, metatype });

  it('every action needs a motif and a UUID idempotency key', async () => {
    await expect(check(FinanceReasonDto, { reason: 'Soupçon de fraude', idempotencyKey: KEY })).resolves.toBeDefined();
    await expect(check(FinanceReasonDto, { reason: '', idempotencyKey: KEY })).rejects.toBeDefined();
    await expect(check(FinanceReasonDto, { reason: 'x' })).rejects.toBeDefined();
    await expect(check(FinanceReasonDto, { reason: 'x', idempotencyKey: 'abc' })).rejects.toBeDefined();
    await expect(check(DenyRefundRequestDto, { idempotencyKey: KEY })).rejects.toBeDefined();
  });

  it('an adjustment is a whole, non-zero number of cents within ±10 000 €', async () => {
    await expect(check(BalanceAdjustmentDto, { amountCents: -250, reason: 'Trop-perçu', idempotencyKey: KEY })).resolves.toBeDefined();
    for (const amountCents of [0, 1.5, 1_000_001, -1_000_001]) {
      await expect(check(BalanceAdjustmentDto, { amountCents, reason: 'x', idempotencyKey: KEY })).rejects.toBeDefined();
    }
  });

  it('the transactions filters are enums, a UUID and ISO dates', async () => {
    await expect(check(FinanceTransactionsQueryDto, { type: 'payout', status: 'pending', page: '2', from: '2026-12-01T00:00:00.000Z' }, 'query')).resolves.toMatchObject({ page: 2 });
    for (const bad of [{ type: 'gift' }, { status: 'paid' }, { userId: 'me' }, { from: 'hier' }]) {
      await expect(check(FinanceTransactionsQueryDto, bad, 'query')).rejects.toBeDefined();
    }
  });
});
