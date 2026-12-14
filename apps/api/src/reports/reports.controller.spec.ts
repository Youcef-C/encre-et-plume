import { HttpException } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import type { ReportsService } from './reports.service';
import type { RedisService } from '../redis/redis.service';
import type { AuthRequest } from '../auth/guards/session.guard';

const req = { accountId: 'acc-a' } as AuthRequest;
const dto = { targetType: 'work', targetId: 'w1', reason: 'spam' } as const;

function build(count = 1) {
  const service = { create: jest.fn().mockResolvedValue({ reportId: 'r1', status: 'queued' }) };
  const redis = { incrOrThrow: jest.fn().mockResolvedValue(count), expire: jest.fn() };
  return {
    controller: new ReportsController(service as unknown as ReportsService, redis as unknown as RedisService),
    service,
  };
}

describe('ReportsController', () => {
  it('uses the session account as reporter', async () => {
    const { controller, service } = build();
    await expect(controller.create(req, dto)).resolves.toEqual({ reportId: 'r1', status: 'queued' });
    expect(service.create).toHaveBeenCalledWith('acc-a', dto);
  });

  it('429s past the hourly limit', async () => {
    const { controller, service } = build(21);
    await expect(controller.create(req, dto)).rejects.toBeInstanceOf(HttpException);
    expect(service.create).not.toHaveBeenCalled();
  });
});
