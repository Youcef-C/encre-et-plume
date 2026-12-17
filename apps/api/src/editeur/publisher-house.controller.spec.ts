import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { PublisherHouseAdminController, PublisherHouseController } from './publisher-house.controller';

const r = new Reflector();

describe('Task 35 « Ma maison » routes', () => {
  it('the publisher routes are verified publishers only (an admin passes the guard), behind the session', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, PublisherHouseController)).toEqual([SessionGuard, RolesGuard]);
    const proto = PublisherHouseController.prototype;
    for (const h of [proto.get, proto.update, proto.requestNameChange, proto.cancelNameChange]) {
      expect(r.getAllAndOverride(ROLES_KEY, [h, PublisherHouseController])).toEqual(['editor']);
    }
  });

  it('the name decision is admin only', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, PublisherHouseAdminController)).toEqual([SessionGuard, RolesGuard]);
    expect(r.getAllAndOverride(ROLES_KEY, [PublisherHouseAdminController.prototype.decide, PublisherHouseAdminController])).toEqual(['admin']);
  });

  it('every route acts for the session account, never an id from the body', async () => {
    const house = {
      get: jest.fn(), update: jest.fn(), requestNameChange: jest.fn(), cancelNameChange: jest.fn(), decideName: jest.fn(),
    };
    const c = new PublisherHouseController(house as never);
    const req = { accountId: 'ed-1' } as never;
    await c.get(req);
    await c.update(req, { website: 'https://k.fr' });
    await c.requestNameChange(req, { name: 'Kodama Manga' });
    await c.cancelNameChange(req);
    expect(house.get).toHaveBeenCalledWith('ed-1');
    expect(house.update).toHaveBeenCalledWith('ed-1', { website: 'https://k.fr' });
    expect(house.requestNameChange).toHaveBeenCalledWith('ed-1', 'Kodama Manga');
    expect(house.cancelNameChange).toHaveBeenCalledWith('ed-1');
    const dto = { decision: 'approve' as const, name: 'Kodama Manga' };
    await new PublisherHouseAdminController(house as never).decide({ accountId: 'admin-1' } as never, 'ed-1', dto);
    expect(house.decideName).toHaveBeenCalledWith('ed-1', 'admin-1', dto);
  });
});
