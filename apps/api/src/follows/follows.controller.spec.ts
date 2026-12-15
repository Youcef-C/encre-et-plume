import { ParseUUIDPipe } from '@nestjs/common';
import { FollowsController } from './follows.controller';
import type { FollowsService } from './follows.service';
import type { AuthRequest } from '../auth/guards/session.guard';

const req = { accountId: 'acc-a' } as AuthRequest;

function build() {
  const service = { follow: jest.fn().mockResolvedValue(undefined), unfollow: jest.fn().mockResolvedValue(undefined), list: jest.fn().mockResolvedValue({}) };
  return { controller: new FollowsController(service as unknown as FollowsService), service };
}

describe('FollowsController', () => {
  it('POST uses the session account as follower', async () => {
    const { controller, service } = build();
    await controller.follow(req, { creatorId: 'c1' });
    expect(service.follow).toHaveBeenCalledWith('acc-a', 'c1');
  });

  it('DELETE uses the session account as follower', async () => {
    const { controller, service } = build();
    await controller.unfollow(req, { creatorId: 'c1' });
    expect(service.unfollow).toHaveBeenCalledWith('acc-a', 'c1');
  });

  it('GET passes the optional viewer, cursor and numeric limit', async () => {
    const { controller, service } = build();
    await controller.list({} as AuthRequest, 'c1', 'cur', '10');
    expect(service.list).toHaveBeenCalledWith('c1', undefined, 'cur', 10);
  });

  it('rejects a non-UUID cursor with 400 instead of reaching Prisma', async () => {
    const pipe = new ParseUUIDPipe({ optional: true });
    const meta = { type: 'query' as const, data: 'cursor' };
    await expect(pipe.transform('abc', meta)).rejects.toMatchObject({ status: 400 });
    await expect(pipe.transform(undefined as unknown as string, meta)).resolves.toBeUndefined();
  });
});
