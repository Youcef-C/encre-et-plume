import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { BlocksController, HiddenWorksController } from './blocks.controller';
import { SessionGuard } from '../auth/guards/session.guard';
import type { BlocksService } from './blocks.service';
import type { AuthRequest } from '../auth/guards/session.guard';

const req = { accountId: 'acc-a' } as AuthRequest;

function build() {
  const service = {
    create: jest.fn().mockResolvedValue({ id: 'blk-1', userId: 'acc-b', kind: 'block', createdAt: 'x' }),
    remove: jest.fn().mockResolvedValue(undefined),
    list: jest.fn().mockResolvedValue({ items: [] }),
  };
  return { controller: new BlocksController(service as unknown as BlocksService), service };
}

describe('BlocksController', () => {
  it('POST delegates the session account as the blocker', async () => {
    const { controller, service } = build();
    await controller.create(req, { userId: 'acc-b', kind: 'block' });
    expect(service.create).toHaveBeenCalledWith('acc-a', { userId: 'acc-b', kind: 'block' });
  });

  it('GET lists the caller own rows', async () => {
    const { controller, service } = build();
    await controller.list(req);
    expect(service.list).toHaveBeenCalledWith('acc-a');
  });

  it('DELETE passes a valid kind through', async () => {
    const { controller, service } = build();
    await controller.remove(req, 'acc-b', 'mute');
    expect(service.remove).toHaveBeenCalledWith('acc-a', 'acc-b', 'mute');
  });

  it('DELETE 400s on a missing or invalid kind query', async () => {
    const { controller, service } = build();
    await expect(controller.remove(req, 'acc-b', undefined)).rejects.toThrow(BadRequestException);
    await expect(controller.remove(req, 'acc-b', 'nope')).rejects.toThrow(BadRequestException);
    expect(service.remove).not.toHaveBeenCalled();
  });
});

describe('HiddenWorksController (DR-3)', () => {
  const service = {
    workHidden: jest.fn().mockResolvedValue({ hidden: true }),
    setWorkHidden: jest.fn().mockResolvedValue(undefined),
  };
  const controller = new HiddenWorksController(service as unknown as BlocksService);

  it('needs a session; reads, hides and unhides for the session account only', async () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, HiddenWorksController)).toEqual([SessionGuard]);
    await expect(controller.state(req, 'brume')).resolves.toEqual({ hidden: true });
    await controller.hide(req, 'brume');
    await controller.unhide(req, 'brume');
    expect(service.workHidden).toHaveBeenCalledWith('acc-a', 'brume');
    expect(service.setWorkHidden.mock.calls).toEqual([['acc-a', 'brume', true], ['acc-a', 'brume', false]]);
  });
});
