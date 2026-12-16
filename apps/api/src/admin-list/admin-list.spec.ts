import { BadRequestException } from '@nestjs/common';
import { pageArgs, parseAdminListQuery, type AdminListSpec } from './admin-list';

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
