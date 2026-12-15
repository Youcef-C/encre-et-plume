import { HttpException } from '@nestjs/common';
import { ContestsController } from './contests.controller';
import type { ContestsService } from './contests.service';
import type { RedisService } from '../redis/redis.service';
import type { AuthRequest } from '../auth/guards/session.guard';

describe('ContestsController', () => {
  const req = { accountId: 'a' } as AuthRequest;
  it('truncates a fractional limit and maps the status query', async () => {
    const service = { list: jest.fn().mockResolvedValue({ items: [], nextCursor: null }) };
    await new ContestsController(service as unknown as ContestsService, {} as RedisService).list(req, 'active', undefined, '2.5');
    expect(service.list).toHaveBeenCalledWith({ status: 'active', cursor: undefined, limit: 2, viewerId: 'a', identityDegraded: false });
  });

  it('withdraws an entry as the session account (AD-9, owner 2026-12-15)', async () => {
    const service = { withdraw: jest.fn().mockResolvedValue(undefined) };
    await new ContestsController(service as unknown as ContestsService, {} as RedisService).withdraw(req, 'c', 'e');
    expect(service.withdraw).toHaveBeenCalledWith('a', 'c', 'e');
  });

  it('rate-limits vote toggles per account (429 past the cap) before touching the service', async () => {
    const service = { vote: jest.fn() };
    const redis = { incrOrThrow: jest.fn().mockResolvedValue(61), expire: jest.fn() };
    const c = new ContestsController(service as unknown as ContestsService, redis as unknown as RedisService);
    await expect(c.vote(req, 'c', 'e')).rejects.toBeInstanceOf(HttpException);
    expect(service.vote).not.toHaveBeenCalled();
  });
});
