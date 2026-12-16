import { BadRequestException, ConflictException } from '@nestjs/common';
import { dateRange, oneOf, pageArgs, parseAdminListQuery, runBulk, yesNo, type AdminListSpec } from './admin-list';

const spec: AdminListSpec<'createdAt' | 'email', 'role'> = {
  sorts: ['createdAt', 'email'],
  defaultSort: 'createdAt',
  defaultDir: 'desc',
  filters: ['role'],
};
const uuid = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('parseAdminListQuery', () => {
  it('applies defaults', () => {
    expect(parseAdminListQuery({}, spec)).toEqual({ sort: 'createdAt', dir: 'desc', page: 1, size: 25, filters: {} });
  });
  it.each([
    { sort: 'bogus' }, { dir: 'up' }, { size: '30' }, { page: '0' }, { page: 'abc' }, { foo: '1' },
    { ids: Array.from({ length: 101 }, () => uuid).join(',') }, { ids: 'nope' }, { q: 'x'.repeat(120) },
  ])('rejects %j', (raw) => {
    expect(() => parseAdminListQuery(raw, spec)).toThrow(BadRequestException);
  });
  it('splits filters, parses paging and ids', () => {
    const r = parseAdminListQuery({ role: 'admin,editor', page: '3', size: '50', q: ' bob ', sort: 'email', dir: 'asc', ids: uuid }, spec);
    expect(r).toMatchObject({ filters: { role: ['admin', 'editor'] }, page: 3, size: 50, q: 'bob', sort: 'email', dir: 'asc', ids: [uuid] });
  });
  it('pageArgs', () => expect(pageArgs({ page: 3, size: 50 })).toEqual({ skip: 100, take: 50 }));
});

describe('filter helpers', () => {
  it('oneOf', () => {
    expect(oneOf(undefined, ['a'], 'k')).toBeUndefined();
    expect(oneOf(['a'], ['a', 'b'], 'k')).toEqual(['a']);
    expect(() => oneOf(['z'], ['a'], 'k')).toThrow(BadRequestException);
  });
  it('yesNo', () => {
    expect(yesNo(['yes'], 'k')).toBe(true);
    expect(yesNo(['no'], 'k')).toBe(false);
    expect(yesNo(['yes', 'no'], 'k')).toBeUndefined();
    expect(() => yesNo(['maybe'], 'k')).toThrow(BadRequestException);
  });
  it('dateRange', () => {
    expect(dateRange({ createdFrom: ['2026-12-01'], createdTo: ['2026-12-02'] }, 'created')).toEqual({ gte: new Date('2026-11-30T23:00:00.000Z'), lte: new Date('2026-12-02T22:59:59.999Z') });
    // summer (UTC+2) and the DST switch day (spring forward 2026-03-29)
    expect(dateRange({ createdFrom: ['2026-07-01'], createdTo: ['2026-07-01'] }, 'created')).toEqual({ gte: new Date('2026-06-30T22:00:00.000Z'), lte: new Date('2026-07-01T21:59:59.999Z') });
    expect(dateRange({ createdFrom: ['2026-03-29'], createdTo: ['2026-03-29'] }, 'created')).toEqual({ gte: new Date('2026-03-28T23:00:00.000Z'), lte: new Date('2026-03-29T21:59:59.999Z') });
    expect(dateRange({}, 'created')).toBeUndefined();
    for (const v of ['nope', '2026-13-01', '2026-02-30']) expect(() => dateRange({ createdFrom: [v] }, 'created')).toThrow(BadRequestException);
  });
  it('runBulk collects failures and caps ids', async () => {
    const r = await runBulk([uuid, '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c'], async (id) => { if (id === uuid) throw new ConflictException('boom'); });
    expect(r).toEqual({ done: 1, failed: [{ id: uuid, reason: 'boom' }] });
    const bug = await runBulk([uuid], async () => { throw new Error('PrismaClientKnownRequestError secret table'); });
    expect(bug).toEqual({ done: 0, failed: [{ id: uuid, reason: 'Erreur inattendue. Réessayez plus tard.' }] });
    await expect(runBulk([], async () => undefined)).rejects.toThrow(BadRequestException);
  });
});
