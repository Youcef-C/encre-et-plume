import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { EditorAccountsAdminController } from './editor-accounts-admin.controller';

describe('EditorAccountsAdminController authz (AD-3)', () => {
  it('is admin-only: verifying a publisher is the admin gate', () => {
    expect(Reflect.getMetadata(ROLES_KEY, EditorAccountsAdminController)).toEqual(['admin']);
  });
});

describe('EditorAccountsAdminController export (AD-1)', () => {
  it('logs the export, writes the header and refuses unknown keys', async () => {
    const svc = { count: jest.fn().mockResolvedValue(0), exportRows: jest.fn() };
    const actionLog = { recordOrFail: jest.fn() };
    const out: string[] = [];
    const res = { setHeader: jest.fn(), write: jest.fn((x: string) => out.push(x)), end: jest.fn() };
    const c = new EditorAccountsAdminController(svc as never, { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn() } as never, actionLog as never);
    await c.export({ accountId: 'a', headers: {} } as never, res as never, { status: 'pending' });
    expect(out[0]).toBe('﻿Demande du;Maison;Nom;Courriel;Site;Statut;Décidé le;Décidé par;Motif\r\n');
    expect(actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin_export', metadata: { list: 'editor_accounts', filters: { status: ['pending'] }, rows: 0 } }));
    await expect(c.export({ accountId: 'a', headers: {} } as never, res as never, { bogus: '1' })).rejects.toThrow('Paramètre inconnu');
  });
});

describe('EditorAccountsAdminController add (Task 26)', () => {
  it('adds for the session admin, never a body actor', async () => {
    const svc = { add: jest.fn().mockResolvedValue({ id: 'r9' }) };
    const c = new EditorAccountsAdminController(svc as never, {} as never, {} as never);
    const dto = { accountId: '0190aaaa-0000-7000-8000-000000000001', houseName: 'Éditions Lotus' };
    await expect(c.add({ accountId: 'admin-1' } as never, dto)).resolves.toEqual({ id: 'r9' });
    expect(svc.add).toHaveBeenCalledWith('admin-1', dto);
  });
});
