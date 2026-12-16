/**
 * AD-12: every « Finances » route is ADMIN ONLY (the rédaction staff is excluded from financial data), the role re-read
 * from the database; the bodies are validated at the trust boundary (a motif, an idempotency key, a non-zero amount).
 */
import 'reflect-metadata';
import { BadRequestException, ForbiddenException, ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { AdminFinanceController } from './admin-finance.controller';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { BalanceAdjustmentDto, DenyRefundRequestDto, FinanceReasonDto } from './dto/admin-finance.dto';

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
});

describe('AD-1 finance lists: the contract, the visit log and the exports', () => {
  const parse = (c: AdminFinanceController, m: keyof AdminFinanceController, raw: Record<string, unknown>) => (c[m] as (r: unknown, q: unknown) => Promise<unknown>)({ accountId: 'adm' }, raw);
  const setup = () => {
    const finance = {
      visited: jest.fn().mockResolvedValue(undefined),
      transactions: jest.fn().mockResolvedValue({ items: [] }),
      transactionsExport: jest.fn().mockResolvedValue({ total: 0, fetchChunk: jest.fn() }),
      refundRequests: jest.fn().mockResolvedValue({}),
      refundRequestsExport: jest.fn().mockResolvedValue({ total: 0, fetchChunk: jest.fn() }),
      disputes: jest.fn().mockResolvedValue({}),
      disputesExport: jest.fn().mockResolvedValue({ total: 0, fetchChunk: jest.fn() }),
      freezes: jest.fn().mockResolvedValue({}),
      freezesExport: jest.fn().mockResolvedValue({ total: 0, fetchChunk: jest.fn() }),
      adjustments: jest.fn().mockResolvedValue({}),
      adjustmentsExport: jest.fn().mockResolvedValue({ total: 0, fetchChunk: jest.fn() }),
    };
    const redis = { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn() };
    const actionLog = { recordOrFail: jest.fn().mockResolvedValue(undefined) };
    const res = { setHeader: jest.fn(), write: jest.fn(), end: jest.fn() };
    return { finance, redis, actionLog, res, c: new AdminFinanceController(finance as never, redis as never, actionLog as never) };
  };

  it('every list refuses an unknown sort, filter or value with a 400, before anything is logged or read', async () => {
    const { c, finance } = setup();
    for (const [m, raw] of [
      ['transactions', { sort: 'who' }],
      ['transactions', { nope: '1' }],
      ['refundRequests', { sort: 'details' }],
      ['disputes', { dir: 'sideways' }],
      ['freezes', { status: 'x' }],
      ['adjustments', { size: '7' }],
    ] as const) {
      await expect(parse(c, m, raw)).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect((c.transactionsExport as (r: unknown, s: unknown, q: unknown) => Promise<void>)({ accountId: 'adm' }, {}, { sort: 'who' })).rejects.toBeInstanceOf(BadRequestException);
    expect(finance.visited).not.toHaveBeenCalled();
  });

  it('a list read logs the section visit, then reads with the parsed query (sort allowlisted, default newest first)', async () => {
    const { c, finance } = setup();
    await parse(c, 'transactions', { sort: 'amount', dir: 'asc', type: 'payout,refund', page: '2' });
    expect(finance.visited).toHaveBeenCalledWith('adm', 'transactions');
    expect(finance.transactions).toHaveBeenCalledWith(expect.objectContaining({ sort: 'amount', dir: 'asc', page: 2, filters: { type: ['payout', 'refund'] } }));
    await parse(c, 'transactions', {});
    expect(finance.transactions).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'date', dir: 'desc' }));
  });

  it.each([
    ['transactionsExport', 'transactions', 'Date;Type;De;À;Montant (€);Statut'],
    ['refundRequestsExport', 'refund_requests', 'Demandée le;Personne;Paiement;Montant (€);Motif;Statut;Décidée le;Décidée par;Note de décision'],
    ['disputesExport', 'disputes', 'Ouvert le;Personne;Paiement;Identifiant du litige;Montant (€);Statut;Motif du prestataire;Échéance;Clos le'],
    ['freezesExport', 'payouts', 'Gelé le;Personne;Motif;Par'],
    ['adjustmentsExport', 'adjustments', 'Date;Personne;Montant (€);Motif;Par'],
  ] as const)('%s logs the visit and the export, and writes its header', async (m, section, header) => {
    const { c, finance, actionLog, res } = setup();
    await (c[m] as (r: unknown, s: unknown, q: unknown) => Promise<void>)({ accountId: 'adm', headers: {} }, res, { q: 'léa' });
    expect(finance.visited).toHaveBeenCalledWith('adm', section);
    expect(actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'adm', action: 'admin_export', metadata: expect.objectContaining({ filters: { q: 'léa' } }) }));
    expect(res.write).toHaveBeenCalledWith(`\uFEFF${header}\r\n`);
    expect(res.end).toHaveBeenCalled();
  });
});
