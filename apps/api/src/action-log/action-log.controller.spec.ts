import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ValidationPipe } from '@nestjs/common';
import { ActionLogController } from './action-log.controller';
import { ActionLogQueryDto } from './action-log.dto';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthRequest } from '../auth/guards/session.guard';

const reflector = new Reflector();
const roles = (m: keyof ActionLogController) => reflector.get<string[] | undefined>(ROLES_KEY, ActionLogController.prototype[m] as never);

describe('ActionLogController', () => {
  const svc = { page: jest.fn().mockResolvedValue({}), forStaff: jest.fn().mockResolvedValue({}), people: jest.fn().mockResolvedValue({ items: [] }) };
  const ctl = new ActionLogController(svc as never);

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

  it('GET /admin/users/:id/action-log reads the given person, as the session viewer (whose role decides the ip)', async () => {
    await ctl.person({ accountId: 'staff-1' } as AuthRequest, '11111111-1111-4111-8111-111111111111', { from: '2026-12-01T00:00:00.000Z' });
    expect(svc.forStaff).toHaveBeenCalledWith('staff-1', '11111111-1111-4111-8111-111111111111', { page: undefined, limit: undefined, action: undefined, from: '2026-12-01T00:00:00.000Z', to: undefined });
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
