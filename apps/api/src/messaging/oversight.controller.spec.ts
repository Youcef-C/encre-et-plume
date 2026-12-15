import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { OversightController } from './oversight.controller';
import { OversightListQueryDto, OversightThreadQueryDto } from './dto/oversight.dto';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

const reflector = new Reflector();
const ID = '11111111-1111-4111-8111-111111111111';

describe('OversightController (AD-11)', () => {
  const svc = { list: jest.fn().mockResolvedValue({}), thread: jest.fn().mockResolvedValue({}) };
  const ctl = new OversightController(svc as never);

  it('admin + maintainer only, role re-read from the DB by RolesGuard; read-only: every route is a GET', () => {
    expect(reflector.get(GUARDS_METADATA, OversightController)).toEqual([SessionGuard, RolesGuard]);
    expect(reflector.get(ROLES_KEY, OversightController)).toEqual(['admin', 'maintainer']);
    const routes = Object.getOwnPropertyNames(OversightController.prototype).filter((m) => m !== 'constructor');
    expect(routes.map((m) => reflector.get(METHOD_METADATA, (OversightController.prototype as never)[m]))).toEqual(routes.map(() => RequestMethod.GET));
  });

  it('the viewer is the session; the query arrives as strings and is converted once', async () => {
    await ctl.list({ accountId: 'staff-1' } as AuthRequest, { participantId: ID, type: 'group', page: '2', limit: '10', motive: 'securite' });
    expect(svc.list).toHaveBeenCalledWith('staff-1', { participantId: ID, type: 'group', page: 2, limit: 10, motive: 'securite', reportId: undefined });
    await ctl.thread({ accountId: 'staff-1' } as AuthRequest, ID, { page: '3', motive: 'signalement', reportId: ID });
    expect(svc.thread).toHaveBeenCalledWith('staff-1', ID, { page: 3, limit: undefined, motive: 'signalement', reportId: ID });
  });

  it('validates the query: a uuid person, a known type, bounded page and limit', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true });
    const list = (value: object) => pipe.transform(value, { type: 'query', metatype: OversightListQueryDto });
    const thread = (value: object) => pipe.transform(value, { type: 'query', metatype: OversightThreadQueryDto });
    await expect(list({ participantId: ID, type: 'salon', page: '1', limit: '50' })).resolves.toBeDefined();
    await expect(list({ participantId: 'yuki' })).rejects.toBeDefined();
    await expect(list({ type: 'everything' })).rejects.toBeDefined();
    await expect(list({ page: '0' })).rejects.toBeDefined();
    await expect(list({ limit: '51' })).rejects.toBeDefined();
    await expect(thread({ page: '9999999' })).rejects.toBeDefined();
    await expect(thread({ limit: '100' })).resolves.toBeDefined();
    await expect(thread({ limit: '101' })).rejects.toBeDefined();
    // the purpose: a motive from the fixed list, a uuid report id
    await expect(thread({ motive: 'obligation_legale', reportId: ID })).resolves.toBeDefined();
    await expect(thread({ motive: 'curiosite' })).rejects.toBeDefined();
    await expect(list({ participantId: ID, motive: 'signalement', reportId: 'r2' })).rejects.toBeDefined();
  });
});
