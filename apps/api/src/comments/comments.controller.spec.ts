import { GUARDS_METADATA } from '@nestjs/common/constants';
import { HttpException } from '@nestjs/common';
import { CommentsController } from './comments.controller';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { SessionGuard } from '../auth/guards/session.guard';

const guards = (name: keyof CommentsController) =>
  Reflect.getMetadata(GUARDS_METADATA, CommentsController.prototype[name]) as unknown[];

describe('CommentsController', () => {
  const service = { list: jest.fn(), create: jest.fn().mockResolvedValue({ id: 'c1' }), heart: jest.fn(), moderate: jest.fn() };
  const redis = { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn() };
  const ctrl = new CommentsController(service as never, redis as never);

  it('reads are public (optional session), writes need a session', () => {
    expect(guards('list')).toEqual([OptionalSessionGuard]);
    for (const m of ['create', 'moderate', 'heart', 'unheart'] as const) expect(guards(m)).toEqual([SessionGuard]);
  });

  it('the author is the session account, never a body field', async () => {
    await ctrl.create({ accountId: 'me' } as never, { targetType: 'work', targetId: 't', body: 'x' });
    expect(service.create).toHaveBeenCalledWith('me', expect.anything());
  });

  it('429s past the hourly limit', async () => {
    redis.incrOrThrow.mockResolvedValue(31);
    await expect(ctrl.create({ accountId: 'me' } as never, { targetType: 'work', targetId: 't', body: 'x' })).rejects.toBeInstanceOf(HttpException);
  });

  it('hearts and unhearts through the same service call', async () => {
    await ctrl.heart({ accountId: 'me' } as never, 'c1');
    await ctrl.unheart({ accountId: 'me' } as never, 'c1');
    expect(service.heart.mock.calls).toEqual([['me', 'c1', true], ['me', 'c1', false]]);
  });

  it('moderation acts as the session account, never a body field', async () => {
    await ctrl.moderate({ accountId: 'me' } as never, 'c1', { action: 'hide' });
    expect(service.moderate).toHaveBeenCalledWith('me', 'c1', 'hide');
  });
});
