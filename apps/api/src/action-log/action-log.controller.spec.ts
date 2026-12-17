import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ActionLogController } from './action-log.controller';
import { ActionLogQueryDto } from './action-log.dto';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthRequest } from '../auth/guards/session.guard';

const reflector = new Reflector();
const roles = (m: keyof ActionLogController) => reflector.get<string[] | undefined>(ROLES_KEY, ActionLogController.prototype[m] as never);

describe('ActionLogController', () => {
  const svc = { page: jest.fn().mockResolvedValue({}), staffList: jest.fn().mockResolvedValue({}), staffExport: jest.fn().mockResolvedValue({ total: 0, fetchChunk: jest.fn() }), recordOrFail: jest.fn(), people: jest.fn().mockResolvedValue({ items: [] }) };
  const ctl = new ActionLogController(svc as never, { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn() } as never);

  it('is behind the session + role guards; staff endpoints are admin + maintainer, the self one any session', () => {
    expect(reflector.get(GUARDS_METADATA, ActionLogController)).toEqual([SessionGuard, RolesGuard]);
    expect(roles('person')).toEqual(['admin', 'maintainer']);
    expect(roles('people')).toEqual(['admin', 'maintainer']);
    expect(roles('mine')).toBeUndefined();
  });

  it('GET /me/action-log is structurally own-only: the actor is the session, never a parameter', async () => {
    await ctl.mine({ accountId: 'me' } as AuthRequest, { page: '2', limit: '10', action: 'login' });
    expect(svc.page).toHaveBeenCalledWith('me', { page: 2, limit: 10, action: 'login', from: undefined, to: undefined }, true);
  });

  it('Task 25 fix 2: in « Voir en tant que » the own log shows no IP address nor browser', async () => {
    svc.page.mockResolvedValueOnce({ items: [{ id: 'l1', action: 'login', ip: '203.0.113.9', userAgent: 'Firefox' }], page: 1, pageSize: 25, total: 1 });
    const res = await ctl.mine({ accountId: 'me', viewAs: { jti: 'j', adminId: 'admin-1', adminName: 'Awa', targetId: 'me', until: '2099-01-01T00:00:00.000Z' } } as unknown as AuthRequest, {});
    expect(res.items[0]).toMatchObject({ action: 'login', ip: null, userAgent: null });
  });

  it('GET /admin/users/:id/action-log reads the given person, as the session viewer (whose role decides the ip)', async () => {
    await ctl.person({ accountId: 'staff-1' } as AuthRequest, '11111111-1111-4111-8111-111111111111', { createdFrom: '2026-12-01', action: 'login,logout' });
    expect(svc.staffList).toHaveBeenCalledWith('staff-1', '11111111-1111-4111-8111-111111111111', expect.objectContaining({ sort: 'createdAt', dir: 'desc', page: 1, size: 25, filters: { createdFrom: ['2026-12-01'], action: ['login', 'logout'] } }));
    expect(() => ctl.person({ accountId: 's' } as AuthRequest, 'x', { sort: 'ip' })).toThrow(BadRequestException);
    expect(() => ctl.person({ accountId: 's' } as AuthRequest, 'x', { bogus: '1' })).toThrow(BadRequestException);
  });

  it('the export is the same list: admin + maintainer, header from the screen, logged as admin_export', async () => {
    expect(roles('export')).toEqual(['admin', 'maintainer']);
    const out: string[] = [];
    const res = { setHeader: jest.fn(), write: jest.fn((x: string) => out.push(x)), end: jest.fn() };
    await ctl.export({ accountId: 'staff-1', headers: {} } as never, res as never, 'u1', { action: 'login' });
    expect(out[0]).toBe('﻿Date;Action;Cible;Identifiant de la cible;Adresse IP;Navigateur\r\n');
    expect(svc.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'staff-1', action: 'admin_export', metadata: { list: 'action_log', filters: { action: ['login'], personId: 'u1' }, rows: 0 } }));
  });

  it('validates the query: bounded page and limit, a known action, ISO dates', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true });
    const check = (value: object) => pipe.transform(value, { type: 'query', metatype: ActionLogQueryDto });
    await expect(check({ page: '1', limit: '50', action: 'role_change', from: '2026-12-01T00:00:00.000Z', to: '2026-12-14T23:59:59.999Z' })).resolves.toBeDefined();
    await expect(check({ page: '0' })).rejects.toBeDefined();
    await expect(check({ page: '9999999' })).rejects.toBeDefined();
    await expect(check({ limit: '51' })).rejects.toBeDefined();
    await expect(check({ action: 'delete_everything' })).rejects.toBeDefined();
    await expect(check({ from: 'hier' })).rejects.toBeDefined();
  });
});
