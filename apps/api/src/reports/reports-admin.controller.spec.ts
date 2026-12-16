import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ReportsAdminController } from './reports-admin.controller';
import { BulkReportsDto } from './dto/report-admin.dto';

describe('ReportsAdminController authz (AD-2)', () => {
  it('is open to maintainer and admin only', () => {
    expect(Reflect.getMetadata(ROLES_KEY, ReportsAdminController)).toEqual(['admin', 'maintainer']);
  });

  it('parses the list query, and passes the caller to the bulk decision', async () => {
    const service = { list: jest.fn().mockResolvedValue({}), bulk: jest.fn().mockResolvedValue({ done: 1, failed: [] }) };
    const ctrl = new ReportsAdminController(service as never, {} as never, {} as never);
    await ctrl.list({ status: 'a_traiter', page: '2' });
    expect(service.list).toHaveBeenCalledWith(expect.objectContaining({ page: 2, filters: { status: ['a_traiter'] } }));
    expect(() => ctrl.list({ foo: 'x' })).toThrow('Paramètre inconnu : foo');
    await ctrl.bulk({ accountId: 'staff' } as never, { action: 'dismiss', note: 'Rien', ids: ['a'] });
    expect(service.bulk).toHaveBeenCalledWith('staff', 'dismiss', 'Rien', ['a']);
  });

  it('only dismiss and resolve are bulk actions', () => {
    const errors = (o: object) => validateSync(plainToInstance(BulkReportsDto, o) as object).map((e) => e.property);
    const ids = ['0190aaaa-0000-7000-8000-000000000001'];
    expect(errors({ action: 'ban', note: 'x', ids })).toEqual(['action']);
    expect(errors({ action: 'resolve', note: 'x', ids: [] })).toEqual(['ids']);
    expect(errors({ action: 'resolve', note: 'x', ids })).toEqual([]);
  });
});
