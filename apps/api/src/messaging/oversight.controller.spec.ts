import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { BadRequestException, RequestMethod, ValidationPipe } from '@nestjs/common';
import { OversightController } from './oversight.controller';
import { OversightThreadQueryDto } from './dto/oversight.dto';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

const reflector = new Reflector();
const ID = '11111111-1111-4111-8111-111111111111';

describe('OversightController (AD-11)', () => {
  const svc = { list: jest.fn().mockResolvedValue({}), thread: jest.fn().mockResolvedValue({}), exportList: jest.fn().mockResolvedValue({ total: 0, fetchChunk: jest.fn() }) };
  const actionLog = { recordOrFail: jest.fn() };
  const ctl = new OversightController(svc as never, { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn() } as never, actionLog as never);

  it('admin + maintainer only, role re-read from the DB by RolesGuard; read-only: every route is a GET', () => {
    expect(reflector.get(GUARDS_METADATA, OversightController)).toEqual([SessionGuard, RolesGuard]);
    expect(reflector.get(ROLES_KEY, OversightController)).toEqual(['admin', 'maintainer']);
    const routes = Object.getOwnPropertyNames(OversightController.prototype).filter((m) => m !== 'constructor');
    expect(routes.map((m) => reflector.get(METHOD_METADATA, (OversightController.prototype as never)[m]))).toEqual(routes.map(() => RequestMethod.GET));
  });

  it('the viewer is the session; the list query is the AD-1 contract, filters stay strings', async () => {
    await ctl.list({ accountId: 'staff-1' } as AuthRequest, { participantId: ID, type: 'group', page: '2', size: '50', motive: 'securite', sort: 'messageCount' });
    expect(svc.list).toHaveBeenCalledWith('staff-1', expect.objectContaining({ page: 2, size: 50, sort: 'messageCount', filters: { participantId: [ID], type: ['group'], motive: ['securite'] } }));
    expect(() => ctl.list({ accountId: 's' } as AuthRequest, { limit: '10' })).toThrow(BadRequestException);
    await ctl.thread({ accountId: 'staff-1' } as AuthRequest, ID, { page: '3', motive: 'signalement', reportId: ID });
    expect(svc.thread).toHaveBeenCalledWith('staff-1', ID, { page: 3, limit: undefined, motive: 'signalement', reportId: ID });
  });

  it('the export: the conversations list only, audited by the service then recorded as admin_export, header from the screen', async () => {
    const out: string[] = [];
    const res = { setHeader: jest.fn(), write: jest.fn((x: string) => out.push(x)), end: jest.fn() };
    await ctl.export({ accountId: 'staff-1', headers: {} } as never, res as never, { participantId: ID, motive: 'securite' });
    expect(svc.exportList).toHaveBeenCalledWith('staff-1', expect.objectContaining({ filters: { participantId: [ID], motive: ['securite'] } }));
    expect(svc.thread).toHaveBeenCalledTimes(1); // only the thread call above
    expect(out[0]).toBe('﻿Type;Nom;Participants;Projet;Messages;Membres;Dernière activité\r\n');
    expect(actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin_export', metadata: { list: 'conversations', filters: { participantId: [ID], motive: ['securite'] }, rows: 0 } }));
  });

  it('validates the thread query: bounded page and limit, a motive from the list, a uuid report id', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true });
    const thread = (value: object) => pipe.transform(value, { type: 'query', metatype: OversightThreadQueryDto });
    await expect(thread({ page: '9999999' })).rejects.toBeDefined();
    await expect(thread({ limit: '100' })).resolves.toBeDefined();
    await expect(thread({ limit: '101' })).rejects.toBeDefined();
    // the purpose: a motive from the fixed list, a uuid report id
    await expect(thread({ motive: 'obligation_legale', reportId: ID })).resolves.toBeDefined();
    await expect(thread({ motive: 'curiosite' })).rejects.toBeDefined();
    await expect(thread({ motive: 'signalement', reportId: 'r2' })).rejects.toBeDefined();
  });
});
