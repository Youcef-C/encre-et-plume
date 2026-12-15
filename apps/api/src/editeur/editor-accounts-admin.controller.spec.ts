import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { EditorAccountsAdminController } from './editor-accounts-admin.controller';

describe('EditorAccountsAdminController authz (AD-3)', () => {
  it('is admin-only: verifying a publisher is the admin gate', () => {
    expect(Reflect.getMetadata(ROLES_KEY, EditorAccountsAdminController)).toEqual(['admin']);
  });
});
