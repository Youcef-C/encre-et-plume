import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { applyBan, applyUnban, reconcileBanFlags, syncBanFlag } from './ban';
import { emailHash } from './email-denylist';

const UID = '11111111-1111-4111-8111-111111111111';
const target = (over: Record<string, unknown> = {}) => ({ id: 'u2', role: 'utilisateur', email: 'a@b.fr', displayName: 'Aya', deletedAt: null, bannedAt: null, ...over });

/** The ids a set-based UPDATE was asked to flip (the first Sql value that wraps an array). */
const idsOf = (values: unknown[]): string[] => (values.map((v) => (v as { values?: unknown[] })?.values?.[0]).find((x) => Array.isArray(x)) ?? []) as string[];

function make(over: { actorRole?: string; target?: unknown; admins?: number } = {}) {
  const calls: { sql: string; ids: string[] }[] = [];
  const tx = {
    account: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve(where.id === 'u1' ? { role: over.actorRole ?? 'admin' } : over.target === undefined ? target() : over.target)),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
    },
    sanction: { create: jest.fn().mockResolvedValue({ id: 's1' }), updateMany: jest.fn().mockResolvedValue({ count: 1 }), findFirst: jest.fn().mockResolvedValue({ id: 's1' }) },
    work: { findMany: jest.fn().mockResolvedValue([{ id: 'w1' }]) },
    illustration: { findMany: jest.fn().mockResolvedValue([{ id: 'i1' }]) },
    comment: { findMany: jest.fn().mockResolvedValue([{ id: 'c1' }, { id: 'c2' }]) },
    review: { findMany: jest.fn().mockResolvedValue([{ id: 'r1', work: { slug: 'neon' } }]) },
    appeal: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    bannedEmail: { createMany: jest.fn().mockResolvedValue({ count: 1 }), deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    moderationAction: { createMany: jest.fn().mockResolvedValue({ count: 0 }), findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('SELECT id FROM "Account"')) return Promise.resolve(Array.from({ length: over.admins ?? 2 }, (_, i) => ({ id: `a${i}` })));
      const ids = idsOf(values);
      calls.push({ sql, ids });
      return Promise.resolve(ids.map((id) => ({ id })));
    }),
  };
  const redis = { setOrThrow: jest.fn().mockResolvedValue(undefined), delOrThrow: jest.fn().mockResolvedValue(undefined) };
  return { tx, redis, calls, ban: (userId = 'u2', input = {}) => applyBan(tx as never, redis as never, 'u1', userId, { reason: 'Harcèlement', ...input }) };
}

describe('applyBan', () => {
  it('flags the account, records the sanction, hides everything set-based and ends its sessions', async () => {
    const { tx, redis, calls, ban } = make();
    const r = await ban('u2', { sourceContext: 'profil', sourceId: 'u2' });
    expect(tx.account.updateMany).toHaveBeenCalledWith({ where: { id: 'u2', bannedAt: null }, data: { bannedAt: expect.any(Date) } });
    expect(tx.sanction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'u2', type: 'ban', reason: 'Harcèlement', actorId: 'u1', sourceContext: 'profil' }) });
    // One statement per kind, never a per-item loop: works, illustrations, comments, reviews.
    expect(calls.map((c) => c.ids)).toEqual([['w1'], ['i1'], ['c1', 'c2'], ['r1']]);
    expect(calls[0].sql).toContain('"moderationStatus"');
    expect(calls[2].sql).toContain('"moderatedById"');
    // One audit createMany per kind, carrying the sanction id so the unban restores exactly these.
    expect(tx.moderationAction.createMany).toHaveBeenCalledTimes(4);
    expect(tx.moderationAction.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ targetType: 'comment', targetId: 'c1', action: 'hide', sanctionId: 's1', actorWasStaff: true }), expect.objectContaining({ targetId: 'c2' })],
    });
    expect(redis.setOrThrow).toHaveBeenCalledWith('banned:u2', '1');
    expect(redis.setOrThrow).toHaveBeenCalledWith('session-epoch-ms:u2', expect.any(String), expect.any(Number));
    expect(r.touched).toEqual({ work: ['w1'], illustration: ['i1'], comment: ['c1', 'c2'], review: ['r1'], reviewSlugs: ['neon'] });
  });

  it('owner 2026-12-15: denylists the keyed hash of the address in the same transaction, never the address itself', async () => {
    const { tx, ban } = make();
    await ban();
    expect(tx.bannedEmail.createMany).toHaveBeenCalledWith({ data: [{ accountId: 'u2', emailHash: emailHash('a@b.fr') }], skipDuplicates: true });
    expect(JSON.stringify(tx.bannedEmail.createMany.mock.calls)).not.toContain('a@b.fr');
  });

  it('Redis is the last step: nothing is written when the cascade fails, and an outage fails the ban', async () => {
    const early = make();
    early.tx.comment.findMany.mockRejectedValue(new Error('db'));
    await expect(early.ban()).rejects.toThrow('db');
    expect(early.redis.setOrThrow).not.toHaveBeenCalled();
    const down = make();
    down.redis.setOrThrow.mockRejectedValue(new Error('down'));
    await expect(down.ban()).rejects.toThrow('down');
  });

  it('only hides works the person alone creates (current creators)', async () => {
    const { tx, ban } = make();
    await ban();
    expect(tx.work.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ creators: { some: { accountId: 'u2', retiredAt: null }, none: { accountId: { not: 'u2' }, retiredAt: null } } }) }),
    );
  });

  it('audits only what really changed (a concurrent decision already moved the rest)', async () => {
    const { tx, ban } = make();
    tx.$queryRaw.mockImplementation((strings: TemplateStringsArray, ...values: unknown[]) =>
      Promise.resolve(strings.join('?').includes('SELECT id FROM') ? [{ id: 'a' }, { id: 'b' }] : idsOf(values).slice(0, 1).map((id) => ({ id }))),
    );
    const r = await ban();
    expect(r.touched.comment).toEqual(['c1']);
  });

  it('is admin only, read from the DB', async () => {
    const { tx, ban } = make({ actorRole: 'maintainer' });
    await expect(ban()).rejects.toThrow(ForbiddenException);
    expect(tx.sanction.create).not.toHaveBeenCalled();
  });

  it('refuses a self ban, an unknown or erased account and a second ban', async () => {
    await expect(make().ban('u1')).rejects.toThrow(BadRequestException);
    await expect(make({ target: null }).ban()).rejects.toThrow(NotFoundException);
    await expect(make({ target: target({ deletedAt: new Date() }) }).ban()).rejects.toThrow(NotFoundException);
    await expect(make({ target: target({ bannedAt: new Date() }) }).ban()).rejects.toThrow(ConflictException);
    const racy = make();
    racy.tx.account.updateMany.mockResolvedValue({ count: 0 });
    await expect(racy.ban()).rejects.toThrow(ConflictException);
  });

  it('bans another admin only with an explicit confirmation, never the last one', async () => {
    const admin = target({ role: 'admin' });
    await expect(make({ target: admin }).ban()).rejects.toThrow(BadRequestException);
    await expect(make({ target: admin }).ban('u2', { confirmAdmin: true })).resolves.toBeDefined();
    await expect(make({ target: admin, admins: 1 }).ban('u2', { confirmAdmin: true })).rejects.toThrow('dernier compte admin');
  });
});

describe('applyUnban', () => {
  const hide = (id: string, targetType: string) => ({ id, targetType, targetId: `${targetType}-1` });

  it('closes the sanction, clears the flag last, and restores only what the ban hid and nothing overrode', async () => {
    const { tx, redis, calls } = make({ target: target({ bannedAt: new Date() }) });
    tx.moderationAction.findMany.mockImplementation(({ where }: { where: { sanctionId?: string; targetType?: string } }) =>
      Promise.resolve(
        where.sanctionId
          ? [hide('m1', 'work'), hide('m2', 'illustration'), hide('m3', 'comment')]
          : // work-1 and comment-1: the ban's hide is still the latest row; illustration-1: a later row exists.
            [{ id: where.targetType === 'illustration' ? 'later' : where.targetType === 'work' ? 'm1' : 'm3', targetId: `${where.targetType}-1` }],
      ),
    );
    const r = await applyUnban(tx as never, redis as never, 'u1', 'u2', 'Erreur');
    expect(tx.sanction.updateMany).toHaveBeenCalledWith({ where: { id: 's1', liftedAt: null }, data: { liftedById: 'u1', liftedAt: expect.any(Date), liftReason: 'Erreur' } });
    expect(tx.account.update).toHaveBeenCalledWith({ where: { id: 'u2' }, data: { bannedAt: null } });
    expect(calls.map((c) => c.ids)).toEqual([['work-1'], ['comment-1']]);
    expect(tx.moderationAction.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ targetId: 'work-1', action: 'unhide', sanctionId: 's1' })] });
    expect(redis.delOrThrow).toHaveBeenCalledWith('banned:u2');
    expect(r.touched.work).toEqual(['work-1']);
    expect(r.touched.illustration).toEqual([]);
  });

  it('owner 2026-12-15: frees every address the account had denylisted (an unban, or an appeal lifted through it)', async () => {
    const { tx, redis } = make({ target: target({ bannedAt: new Date() }) });
    await applyUnban(tx as never, redis as never, 'u1', 'u2', null);
    expect(tx.bannedEmail.deleteMany).toHaveBeenCalledWith({ where: { accountId: 'u2' } });
  });

  it('409s when the account is not banned and is admin only', async () => {
    const none = make();
    none.tx.sanction.findFirst.mockResolvedValue(null);
    await expect(applyUnban(none.tx as never, none.redis as never, 'u1', 'u2', null)).rejects.toThrow(ConflictException);
    const m = make({ actorRole: 'maintainer' });
    await expect(applyUnban(m.tx as never, m.redis as never, 'u1', 'u2', null)).rejects.toThrow(ForbiddenException);
  });
});

describe('ban flag reconciliation', () => {
  it('syncBanFlag makes the flag match the database after a rejected transaction', async () => {
    const redis = { setOrThrow: jest.fn(), delOrThrow: jest.fn() };
    const prisma = { account: { findUnique: jest.fn().mockResolvedValue({ bannedAt: null }) } };
    await syncBanFlag(prisma as never, redis as never, 'u2');
    expect(redis.delOrThrow).toHaveBeenCalledWith('banned:u2');
    prisma.account.findUnique.mockResolvedValue({ bannedAt: new Date() });
    await syncBanFlag(prisma as never, redis as never, 'u2');
    expect(redis.setOrThrow).toHaveBeenCalledWith('banned:u2', '1');
    redis.setOrThrow.mockRejectedValue(new Error('down'));
    await expect(syncBanFlag(prisma as never, redis as never, 'u2')).resolves.toBeUndefined(); // best-effort
  });

  it('the sweep re-sets the flag of every banned account and drops orphan flags (and ignores foreign keys)', async () => {
    const redis = { setOrThrow: jest.fn(), delOrThrow: jest.fn(), scanKeys: jest.fn().mockResolvedValue([`banned:${UID}`, 'banned:orphan-not-uuid', 'banned:22222222-2222-4222-8222-222222222222']) };
    const prisma = {
      account: {
        findMany: jest.fn(({ where }: { where: { id?: unknown } }) => Promise.resolve(where.id ? [{ id: UID }] : [{ id: 'u9' }])),
        findUnique: jest.fn().mockResolvedValue({ bannedAt: null }), // the re-read before an orphan flag is dropped
      },
    };
    const fixed = await reconcileBanFlags(prisma as never, redis as never);
    expect(redis.setOrThrow).toHaveBeenCalledWith('banned:u9', '1');
    expect(redis.delOrThrow).toHaveBeenCalledTimes(1);
    expect(redis.delOrThrow).toHaveBeenCalledWith('banned:22222222-2222-4222-8222-222222222222');
    expect(fixed).toBe(1);
  });

  it('a ban committed since the scan keeps its flag (the orphan is re-read before it is dropped)', async () => {
    const orphan = '22222222-2222-4222-8222-222222222222';
    const redis = { setOrThrow: jest.fn(), delOrThrow: jest.fn(), scanKeys: jest.fn().mockResolvedValue([`banned:${orphan}`]) };
    const prisma = { account: { findMany: jest.fn(({ where }: { where: { id?: unknown } }) => Promise.resolve(where.id ? [] : [])), findUnique: jest.fn().mockResolvedValue({ bannedAt: new Date() }) } };
    expect(await reconcileBanFlags(prisma as never, redis as never)).toBe(0); // kept, so not a correction
    expect(redis.delOrThrow).not.toHaveBeenCalled();
    expect(redis.setOrThrow).toHaveBeenCalledWith(`banned:${orphan}`, '1');
  });

  it('the sweep surfaces a Redis error instead of swallowing it (the gc reports the failed sweep)', async () => {
    const orphan = '22222222-2222-4222-8222-222222222222';
    const redis = { setOrThrow: jest.fn(), delOrThrow: jest.fn().mockRejectedValue(new Error('redis down')), scanKeys: jest.fn().mockResolvedValue([`banned:${orphan}`]) };
    const prisma = { account: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValue({ bannedAt: null }) } };
    await expect(reconcileBanFlags(prisma as never, redis as never)).rejects.toThrow('redis down');
  });
});
