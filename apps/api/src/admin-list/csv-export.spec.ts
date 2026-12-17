import { HttpException } from '@nestjs/common';
import { csvCell, runAdminExport } from './csv-export';

describe('csvCell', () => {
  it.each([
    ['a;b', '"a;b"'], ['say "hi"', '"say ""hi"""'], ['=SUM(A1)', "'=SUM(A1)"], ['@cmd', "'@cmd"],
    [-5, '-5'], [19.99, '19,99'], [-5.5, '-5,5'], [12, '12'], [0, '0'], [new Date('2026-12-16T14:30:00Z'), '16/12/2026 15:30'], [null, ''], [undefined, ''], [true, 'Oui'], [false, 'Non'],
  ])('%j', (v, out) => expect(csvCell(v as never)).toBe(out));
});

function setup(count = 1) {
  const out: string[] = [];
  const order: string[] = [];
  const res = {
    setHeader: jest.fn(),
    write: jest.fn((s: string) => { order.push('write'); out.push(s); }),
    end: jest.fn(),
  };
  const redis = { incrOrThrow: jest.fn().mockResolvedValue(count), expire: jest.fn() };
  const actionLog = { recordOrFail: jest.fn(async () => { order.push('log'); }) };
  const req = { accountId: 'acc', ip: '1.1.1.1', headers: {} } as never;
  return { out, order, res, redis, actionLog, req };
}
const base = { list: 'users', filename: 'utilisateurs', filters: { role: 'admin' }, header: ['A', 'B'] };

describe('runAdminExport', () => {
  it('streams BOM, header, chunks, and logs first', async () => {
    const t = setup();
    const fetchChunk = jest.fn()
      .mockResolvedValueOnce(Array.from({ length: 1000 }, () => ['x', 1]))
      .mockResolvedValueOnce([['y', 2]]);
    await runAdminExport(t as never, t.req, t.res as never, { ...base, total: 1001, fetchChunk });
    expect(t.out[0]).toBe('﻿A;B\r\n');
    expect(fetchChunk.mock.calls).toEqual([[0, 1000], [1000, 1]]);
    expect(t.out).toHaveLength(1 + 1001);
    expect(t.order[0]).toBe('log');
    expect(t.actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'acc', action: 'admin_export', metadata: { list: 'users', filters: { role: 'admin' }, rows: 1001 } }));
    expect(t.res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/csv; charset=utf-8');
    expect(t.res.setHeader).toHaveBeenCalledWith('Content-Disposition', expect.stringMatching(/^attachment; filename="utilisateurs-\d{4}-\d\d-\d\d\.csv"$/));
    expect(t.res.end).toHaveBeenCalled();
  });
  it('stops on a short chunk when total over-counts', async () => {
    const t = setup();
    const fetchChunk = jest.fn()
      .mockResolvedValueOnce(Array.from({ length: 1000 }, () => ['x', 1]))
      .mockResolvedValueOnce([['a', 1], ['b', 2], ['c', 3]]);
    await runAdminExport(t as never, t.req, t.res as never, { ...base, total: 5000, fetchChunk });
    expect(fetchChunk).toHaveBeenCalledTimes(2);
    expect(t.out).toHaveLength(1 + 1003);
  });
  it('truncates at the cap', async () => {
    const t = setup();
    const fetchChunk = jest.fn(async (_s: number, take: number) => Array.from({ length: take }, (_, i) => [i, 0]));
    await runAdminExport(t as never, t.req, t.res as never, { ...base, total: 5, maxRows: 3, fetchChunk });
    expect(t.out).toHaveLength(1 + 3 + 1);
    expect(t.out.at(-1)).toBe('Export limité à 100 000 lignes.\r\n');
  });
  it('total 0 writes header only', async () => {
    const t = setup();
    const fetchChunk = jest.fn();
    await runAdminExport(t as never, t.req, t.res as never, { ...base, total: 0, fetchChunk });
    expect(t.out).toEqual(['﻿A;B\r\n']);
    expect(fetchChunk).not.toHaveBeenCalled();
    expect(t.actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ rows: 0 }) }));
  });
  it('writes nothing when the log fails', async () => {
    const t = setup();
    t.actionLog.recordOrFail.mockRejectedValue(new Error('db'));
    await expect(runAdminExport(t as never, t.req, t.res as never, { ...base, total: 1, fetchChunk: jest.fn() })).rejects.toThrow('db');
    expect(t.res.write).not.toHaveBeenCalled();
  });
  it('rate limits the 11th call', async () => {
    const t = setup(11);
    await expect(runAdminExport(t as never, t.req, t.res as never, { ...base, total: 1, fetchChunk: jest.fn() }))
      .rejects.toMatchObject({ status: 429, message: 'Trop d’exports. Réessayez dans quelques minutes.' });
    expect(t.actionLog.recordOrFail).not.toHaveBeenCalled();
    const f = setup(1);
    await runAdminExport(f as never, f.req, f.res as never, { ...base, total: 0, fetchChunk: jest.fn() });
    expect(f.redis.incrOrThrow).toHaveBeenCalledWith('rl:admin-export:acc');
    expect(f.redis.expire).toHaveBeenCalledWith('rl:admin-export:acc', 600);
  });
  it('Task 36: a lazy total is read only after the rate limit and before the log (a refused export reads nothing)', async () => {
    const t = setup(11);
    const total = jest.fn().mockResolvedValue(2);
    await expect(runAdminExport(t as never, t.req, t.res as never, { ...base, total, fetchChunk: jest.fn() })).rejects.toMatchObject({ status: 429 });
    expect(total).not.toHaveBeenCalled();
    const ok = setup(1);
    const order: string[] = [];
    const lazy = jest.fn(async () => { order.push('total'); return 2; });
    ok.actionLog.recordOrFail.mockImplementation(async () => { order.push('log'); });
    await runAdminExport(ok as never, ok.req, ok.res as never, { ...base, total: lazy, fetchChunk: jest.fn().mockResolvedValue([['a', 1], ['b', 2]]) });
    expect(order).toEqual(['total', 'log']);
    expect(ok.actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ rows: 2 }) }));
    expect(ok.out).toHaveLength(3);
  });
  it('Task 25: an admin viewing the site as a staff member spends their own export budget, never the person’s', async () => {
    const t = setup(1);
    const req = { accountId: 'acc', realAccountId: 'admin-1', ip: '1.1.1.1', headers: {} } as never;
    await runAdminExport(t as never, req, t.res as never, { ...base, total: 0, fetchChunk: jest.fn() });
    expect(t.redis.incrOrThrow).toHaveBeenCalledWith('rl:admin-export:admin-1');
  });
  describe('DISABLE_RATE_LIMIT', () => {
    const saved = { d: process.env['DISABLE_RATE_LIMIT'], n: process.env['NODE_ENV'] };
    afterEach(() => {
      for (const [k, v] of [['DISABLE_RATE_LIMIT', saved.d], ['NODE_ENV', saved.n]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    });
    it('is skipped outside production', async () => {
      process.env['DISABLE_RATE_LIMIT'] = 'true';
      process.env['NODE_ENV'] = 'test';
      const t = setup(99);
      await runAdminExport(t as never, t.req, t.res as never, { ...base, total: 0, fetchChunk: jest.fn() });
      expect(t.redis.incrOrThrow).not.toHaveBeenCalled();
      expect(t.res.end).toHaveBeenCalled();
    });
    it('is never honored in production', async () => {
      process.env['DISABLE_RATE_LIMIT'] = 'true';
      process.env['NODE_ENV'] = 'production';
      const t = setup(99);
      await expect(runAdminExport(t as never, t.req, t.res as never, { ...base, total: 0, fetchChunk: jest.fn() })).rejects.toMatchObject({ status: 429 });
    });
  });
});
