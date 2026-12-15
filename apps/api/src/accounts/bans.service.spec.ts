import { BadRequestException } from '@nestjs/common';
import { BansService } from './bans.service';

function make() {
  const tx = {
    account: { findUnique: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve(where.id === 'u1' ? { role: 'admin' } : { id: 'u2', role: 'utilisateur', email: 'a@b.fr', displayName: 'Aya', deletedAt: null, bannedAt: null })), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    sanction: { create: jest.fn().mockResolvedValue({ id: 's1' }) },
    bannedEmail: { createMany: jest.fn().mockResolvedValue({ count: 1 }) }, // owner 2026-12-15: the denylist
    work: { findMany: jest.fn().mockResolvedValue([{ id: 'w1' }]) },
    illustration: { findMany: jest.fn().mockResolvedValue([]) },
    comment: { findMany: jest.fn().mockResolvedValue([]) },
    review: { findMany: jest.fn().mockResolvedValue([]) },
    moderationAction: { createMany: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'w1' }]),
  };
  const prisma = { $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)), account: { findUnique: jest.fn().mockResolvedValue({ bannedAt: null }) } };
  const redis = { setOrThrow: jest.fn(), delOrThrow: jest.fn(), del: jest.fn() };
  const email = { send: jest.fn().mockResolvedValue(undefined) };
  const content = { dropCaches: jest.fn().mockResolvedValue(undefined) };
  const gateway = { disconnectUser: jest.fn().mockResolvedValue(undefined) };
  return { svc: new BansService(prisma as never, redis as never, email as never, content as never, gateway as never, { sign: jest.fn().mockReturnValue('tok') } as never, { create: jest.fn().mockResolvedValue(null) } as never), tx, prisma, redis, email, content, gateway };
}

describe('BansService', () => {
  it('bans, then disconnects the sockets, drops the caches of what was hidden and e-mails the reason', async () => {
    const { svc, content, gateway, email } = make();
    await svc.ban('u1', 'u2', { reason: '  Harcèlement  ' });
    expect(gateway.disconnectUser).toHaveBeenCalledWith('u2');
    expect(content.dropCaches).toHaveBeenCalledWith('work', ['w1']);
    expect(email.send).toHaveBeenCalledWith('account_banned', 'a@b.fr', { displayName: 'Aya', reason: 'Harcèlement', appealUrl: expect.stringContaining('/sanctions/appel?token=tok') });
  });

  it('refuses a blank reason', async () => {
    const { svc, tx } = make();
    await expect(svc.ban('u1', 'u2', { reason: '   ' })).rejects.toThrow(BadRequestException);
    expect(tx.sanction.create).not.toHaveBeenCalled();
  });

  it('a rejected transaction clears the orphan Redis flag when the account is not banned', async () => {
    const { svc, prisma, redis, gateway } = make();
    (prisma.$transaction as jest.Mock).mockRejectedValue(new Error('commit failed'));
    await expect(svc.ban('u1', 'u2', { reason: 'x' })).rejects.toThrow('commit failed');
    expect(prisma.account.findUnique).toHaveBeenCalledWith({ where: { id: 'u2' }, select: { bannedAt: true } });
    expect(redis.delOrThrow).toHaveBeenCalledWith('banned:u2');
    expect(gateway.disconnectUser).not.toHaveBeenCalled();
  });

  it('a failing socket disconnect or e-mail never undoes the committed ban', async () => {
    const { svc, email, gateway } = make();
    gateway.disconnectUser.mockRejectedValue(new Error('adapter'));
    email.send.mockRejectedValue(new Error('queue down'));
    await expect(svc.ban('u1', 'u2', { reason: 'x' })).resolves.toBeUndefined();
  });
});
