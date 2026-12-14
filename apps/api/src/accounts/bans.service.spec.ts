import { BadRequestException } from '@nestjs/common';
import { BansService } from './bans.service';

function make() {
  const tx = {
    account: { findUnique: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve(where.id === 'u1' ? { role: 'admin' } : { id: 'u2', role: 'utilisateur', email: 'a@b.fr', displayName: 'Aya', deletedAt: null, bannedAt: null })), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    sanction: { create: jest.fn().mockResolvedValue({ id: 's1' }) },
    work: { findMany: jest.fn().mockResolvedValue([{ id: 'w1', slug: 'neon' }]), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    illustration: { findMany: jest.fn().mockResolvedValue([]) },
    moderationAction: { create: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)) };
  const redis = { setOrThrow: jest.fn(), delOrThrow: jest.fn(), del: jest.fn(), delByPattern: jest.fn() };
  const email = { send: jest.fn().mockResolvedValue(undefined) };
  return { svc: new BansService(prisma as never, redis as never, email as never), tx, redis, email };
}

describe('BansService', () => {
  it('bans, then drops the caches of the hidden works and e-mails the reason through the catalog', async () => {
    const { svc, redis, email } = make();
    await svc.ban('u1', 'u2', { reason: '  Harcèlement  ' });
    expect(redis.del).toHaveBeenCalledWith('work:neon');
    expect(redis.delByPattern).toHaveBeenCalledWith('home:*');
    expect(email.send).toHaveBeenCalledWith('account_banned', 'a@b.fr', { displayName: 'Aya', reason: 'Harcèlement' });
  });

  it('refuses a blank reason', async () => {
    const { svc, tx } = make();
    await expect(svc.ban('u1', 'u2', { reason: '   ' })).rejects.toThrow(BadRequestException);
    expect(tx.sanction.create).not.toHaveBeenCalled();
  });

  it('a failing e-mail never undoes the committed ban', async () => {
    const { svc, email } = make();
    email.send.mockRejectedValue(new Error('queue down'));
    await expect(svc.ban('u1', 'u2', { reason: 'x' })).resolves.toBeUndefined();
  });
});
