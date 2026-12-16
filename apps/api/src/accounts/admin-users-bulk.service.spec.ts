import { ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { AdminUsersBulkService } from './admin-users-bulk.service';
import { BulkUsersDto } from './dto/bulk-users.dto';

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [ME, A, B, C, ADMIN, GONE] = [id(1), id(2), id(3), id(4), id(5), id(6)];

const errorsFor = async (body: Record<string, unknown>) => (await validate(plainToInstance(BulkUsersDto, body))).map((e) => e.property);

describe('BulkUsersDto', () => {
  it('accepts a ban with a reason, a suspension with a duration, a lift with a type, a role without a reason', async () => {
    expect(await errorsFor({ ids: [A], action: 'ban', reason: 'Spam répété' })).toEqual([]);
    expect(await errorsFor({ ids: [A], action: 'suspend', reason: 'Spam', durationHours: 168 })).toEqual([]);
    expect(await errorsFor({ ids: [A], action: 'lift', reason: 'Erreur', liftType: 'suspension' })).toEqual([]);
    expect(await errorsFor({ ids: [A], action: 'role', role: 'editor' })).toEqual([]);
  });
  it('rejects 101 ids, no id and a non-uuid id', async () => {
    expect(await errorsFor({ ids: Array.from({ length: 101 }, (_, i) => id(i + 10)), action: 'ban', reason: 'Spam' })).toEqual(['ids']);
    expect(await errorsFor({ ids: [], action: 'ban', reason: 'Spam' })).toEqual(['ids']);
    expect(await errorsFor({ ids: ['nope'], action: 'ban', reason: 'Spam' })).toEqual(['ids']);
  });
  it('never grants admin in bulk', async () => {
    expect(await errorsFor({ ids: [A], action: 'role', role: 'admin' })).toEqual(['role']);
    expect(await errorsFor({ ids: [A], action: 'role' })).toEqual(['role']);
  });
  it('a sanction needs a reason of 3 to 500 characters', async () => {
    expect(await errorsFor({ ids: [A], action: 'ban' })).toEqual(['reason']);
    expect(await errorsFor({ ids: [A], action: 'warn', reason: 'ab' })).toEqual(['reason']);
    expect(await errorsFor({ ids: [A], action: 'warn', reason: 'x'.repeat(501) })).toEqual(['reason']);
  });
  it('a suspension needs one of the durations, a lift needs a type', async () => {
    expect(await errorsFor({ ids: [A], action: 'suspend', reason: 'Spam' })).toEqual(['durationHours']);
    expect(await errorsFor({ ids: [A], action: 'suspend', reason: 'Spam', durationHours: 5 })).toEqual(['durationHours']);
    expect(await errorsFor({ ids: [A], action: 'lift', reason: 'Erreur' })).toEqual(['liftType']);
    expect(await errorsFor({ ids: [A], action: 'nuke', reason: 'Erreur' })).toEqual(['action']);
  });
});

function make() {
  const accounts = [
    { id: ME, role: 'admin' },
    { id: A, role: 'utilisateur' },
    { id: B, role: 'editor' },
    { id: C, role: 'maintainer' },
    { id: ADMIN, role: 'admin' },
  ];
  const prisma = {
    account: { findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) => Promise.resolve(accounts.filter((a) => where.id.in.includes(a.id)))) },
    sanction: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const sanctions = { issue: jest.fn().mockResolvedValue(undefined), lift: jest.fn().mockResolvedValue(undefined) };
  const accountsSvc = { updateRole: jest.fn().mockResolvedValue({}) };
  return { prisma, sanctions, accountsSvc, svc: new AdminUsersBulkService(prisma as never, sanctions as never, accountsSvc as never) };
}

describe('AdminUsersBulkService.run', () => {
  it('skips and reports the actor and admin accounts, processes the others', async () => {
    const { svc, sanctions } = make();
    const r = await svc.run(ME, { ids: [ME, A, ADMIN, B], action: 'warn', reason: 'Ton agressif' });
    expect(r).toEqual({ done: 2, failed: [{ id: ME, reason: 'Votre propre compte' }, { id: ADMIN, reason: 'Compte administrateur' }] });
    expect(sanctions.issue.mock.calls).toEqual([
      [ME, A, { level: 'warning', reason: 'Ton agressif' }],
      [ME, B, { level: 'warning', reason: 'Ton agressif' }],
    ]);
  });

  it('a ban on 3 ids issues 3 bans with the same reason', async () => {
    const { svc, sanctions } = make();
    expect(await svc.run(ME, { ids: [A, B, C], action: 'ban', reason: 'Spam' })).toEqual({ done: 3, failed: [] });
    expect(sanctions.issue).toHaveBeenCalledTimes(3);
    for (const target of [A, B, C]) expect(sanctions.issue).toHaveBeenCalledWith(ME, target, { level: 'ban', reason: 'Spam' });
  });

  it('a suspension carries its duration', async () => {
    const { svc, sanctions } = make();
    await svc.run(ME, { ids: [A], action: 'suspend', reason: 'Spam', durationHours: 720 });
    expect(sanctions.issue).toHaveBeenCalledWith(ME, A, { level: 'suspension', reason: 'Spam', durationHours: 720 });
  });

  it('a missing account and a refused sanction land in failed with the error message; the rest still runs', async () => {
    const { svc, sanctions } = make();
    sanctions.issue.mockImplementation((_: string, target: string) => (target === A ? Promise.reject(new ConflictException('Ce compte est déjà banni.')) : Promise.resolve()));
    const r = await svc.run(ME, { ids: [GONE, A, B], action: 'ban', reason: 'Spam' });
    expect(r).toEqual({ done: 1, failed: [{ id: GONE, reason: 'Compte introuvable.' }, { id: A, reason: 'Ce compte est déjà banni.' }] });
    expect(sanctions.issue).toHaveBeenCalledWith(ME, B, expect.anything());
  });

  it('an unexpected error is reported without its internals, and the rest still runs', async () => {
    const { svc, sanctions } = make();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    sanctions.issue.mockRejectedValueOnce(new Error('connection reset by peer'));
    const r = await svc.run(ME, { ids: [A, B], action: 'warn', reason: 'Ton agressif' });
    expect(r).toEqual({ done: 1, failed: [{ id: A, reason: 'Erreur inattendue.' }] });
  });

  it('a role change goes through the role service (its guards and audit), never to admin targets', async () => {
    const { svc, accountsSvc } = make();
    const r = await svc.run(ME, { ids: [A, ADMIN], action: 'role', role: 'maintainer' });
    expect(r).toEqual({ done: 1, failed: [{ id: ADMIN, reason: 'Compte administrateur' }] });
    expect(accountsSvc.updateRole).toHaveBeenCalledWith(A, 'maintainer', ME, undefined);
  });

  it('a lift of suspensions lifts only the active suspensions; a person with none is reported', async () => {
    const { svc, prisma, sanctions } = make();
    prisma.sanction.findMany.mockResolvedValue([{ id: 's-a', userId: A }]);
    const r = await svc.run(ME, { ids: [A, B], action: 'lift', reason: 'Erreur', liftType: 'suspension' });
    expect(prisma.sanction.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: { in: [A, B] }, type: 'suspension', liftedAt: null }) }));
    expect(sanctions.lift.mock.calls).toEqual([[ME, 's-a', 'Erreur']]);
    expect(r).toEqual({ done: 1, failed: [{ id: B, reason: 'Aucune suspension active' }] });
  });

  it('a lift reports the type it looked for', async () => {
    const { svc } = make();
    expect((await svc.run(ME, { ids: [A], action: 'lift', reason: 'Erreur', liftType: 'warning' })).failed).toEqual([{ id: A, reason: 'Aucun avertissement actif' }]);
    expect((await svc.run(ME, { ids: [A], action: 'lift', reason: 'Erreur', liftType: 'ban' })).failed).toEqual([{ id: A, reason: 'Aucun bannissement actif' }]);
  });

  it('a repeated id is processed once', async () => {
    const { svc, sanctions } = make();
    expect(await svc.run(ME, { ids: [A, A], action: 'warn', reason: 'Ton agressif' })).toEqual({ done: 1, failed: [] });
    expect(sanctions.issue).toHaveBeenCalledTimes(1);
  });

  it('a sanction lifted by someone else meanwhile (404/409) counts as lifted', async () => {
    const { svc, prisma, sanctions } = make();
    prisma.sanction.findMany.mockResolvedValue([{ id: 's-a', userId: A }]);
    sanctions.lift.mockRejectedValue(new NotFoundException('Sanction introuvable.'));
    expect(await svc.run(ME, { ids: [A], action: 'lift', reason: 'Erreur', liftType: 'warning' })).toEqual({ done: 1, failed: [] });
  });

  describe('a person holding two active warnings', () => {
    const twoWarnings = () => {
      const m = make();
      m.prisma.sanction.findMany.mockResolvedValue([{ id: 'w1', userId: A }, { id: 'w2', userId: A }]);
      return m;
    };
    const lift = { action: 'lift', reason: 'Erreur', liftType: 'warning' } as const;

    it('lifts both', async () => {
      const { svc, sanctions } = twoWarnings();
      expect(await svc.run(ME, { ids: [A], ...lift })).toEqual({ done: 1, failed: [] });
      expect(sanctions.lift.mock.calls).toEqual([[ME, 'w1', 'Erreur'], [ME, 'w2', 'Erreur']]);
    });

    it('one already lifted by someone else (409) still counts the person as processed', async () => {
      const { svc, sanctions } = twoWarnings();
      sanctions.lift.mockRejectedValueOnce(new ConflictException("Cette sanction n'est plus active."));
      expect(await svc.run(ME, { ids: [A], ...lift })).toEqual({ done: 1, failed: [] });
      expect(sanctions.lift).toHaveBeenCalledTimes(2);
    });

    it('an unexpected error on one still lifts the other and reports how many were lifted', async () => {
      const { svc, sanctions } = twoWarnings();
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      sanctions.lift.mockRejectedValueOnce(new Error('connection reset by peer'));
      expect(await svc.run(ME, { ids: [A, B], ...lift })).toEqual({ done: 0, failed: [{ id: A, reason: '1 avertissement sur 2 levé : Erreur inattendue.' }, { id: B, reason: 'Aucun avertissement actif' }] });
      expect(sanctions.lift.mock.calls).toEqual([[ME, 'w1', 'Erreur'], [ME, 'w2', 'Erreur']]);
    });

    it('a refusal on both reports the refusal with the count', async () => {
      const { svc, sanctions } = twoWarnings();
      sanctions.lift.mockRejectedValue(new ForbiddenException("Seule l'équipe de modération peut sanctionner."));
      expect((await svc.run(ME, { ids: [A], ...lift })).failed).toEqual([{ id: A, reason: "0 avertissement sur 2 levé : Seule l'équipe de modération peut sanctionner." }]);
    });
  });
});
