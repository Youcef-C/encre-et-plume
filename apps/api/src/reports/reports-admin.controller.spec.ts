import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { ReportsAdminController } from './reports-admin.controller';

describe('ReportsAdminController authz (AD-2)', () => {
  it('is open to maintainer and admin only', () => {
    expect(Reflect.getMetadata(ROLES_KEY, ReportsAdminController)).toEqual(['admin', 'maintainer']);
  });
});
