/**
 * Task 35 « Ma maison » against a REAL Postgres: the migration's backfill, the house founded by both approval paths,
 * and a name change decided by an admin (pending, then validated or refused, logged in the decision's transaction,
 * notified), with the 409 of a stale decision. The conditional update, the rollback and the backfill SQL cannot be
 * proven with a mock. Skips when the database is unreachable. The E&P database is on :5436; never point this at :5433.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConflictException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { EditeurService } from './editeur.service';
import { EditorAccountsAdminService, EDITOR_ACCOUNTS_LIST_SPEC } from './editor-accounts-admin.service';
import { PublisherHouseService, houseNameOf } from './publisher-house.service';
import { ActionLogService } from '../action-log/action-log.service';
import { parseAdminListQuery } from '../admin-list/admin-list';
import { dbUnreachable } from '../prisma/db-gate';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const accountIds: string[] = [];
let adminId = '';
const notifications = { create: jest.fn().mockResolvedValue(null) };
const editeur = () => new EditeurService(prisma as never);
const admin = () => new EditorAccountsAdminService(prisma as never, notifications as never);
const houses = () => new PublisherHouseService(prisma as never, {} as never, notifications as never, new ActionLogService(prisma as never));

async function account(k: string, extra: Record<string, unknown> = {}) {
  const a = await prisma.account.create({
    data: { displayName: `T35 ${k}`, email: `t35-${tag}-${k}@example.test`, passwordHash: 'x', profileSlug: `t35-${tag}-${k}`, ...extra },
  });
  accountIds.push(a.id);
  return a.id;
}
/** A verified publisher through the real admin path (so its house is founded the real way). */
async function publisher(k: string, houseName: string) {
  const id = await account(k);
  await admin().add(adminId, { accountId: id, houseName });
  return id;
}
const houseOf = (accountId: string) => prisma.publisherHouse.findUnique({ where: { accountId } });
const logOf = (actorId: string, action: string) => prisma.userActionLog.findMany({ where: { actorId, action } });

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('publisher-house.integration');
    return;
  }
  adminId = await account('admin', { role: 'admin' });
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    await prisma.userActionLog.deleteMany({ where: { OR: [{ actorId: { in: accountIds } }, { targetId: { in: accountIds } }] } });
    await prisma.roleChangeAudit.deleteMany({ where: { userId: { in: accountIds } } });
    await prisma.publisherHouse.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.editorVerificationRequest.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
  }
  await prisma.$disconnect();
});

const maybe = (name: string, fn: () => Promise<void>) => it(name, async () => (dbAvailable ? fn() : undefined), 30000);

describe('Task 35: the backfill (the migration\'s own INSERT, rolled back)', () => {
  const migration = readFileSync(join(__dirname, '../../prisma/migrations/20261222070000_publisher_house/migration.sql'), 'utf8');
  const backfill = migration.slice(migration.indexOf('INSERT INTO "PublisherHouse"'));
  class Rollback extends Error {
    constructor(readonly result: unknown) {
      super('rollback');
    }
  }

  maybe('one house per live publisher with an approved request, from its latest approval; nobody else, an existing house kept', async () => {
    const t = `${tag}-bf`;
    let result: Record<string, { name: string; website: string | null } | null> = {};
    try {
      await prisma.$transaction(
        async (tx) => {
          const mk = (k: string, extra: Record<string, unknown> = {}) =>
            tx.account.create({ data: { displayName: `T35 ${k}`, email: `t35-${t}-${k}@example.test`, passwordHash: 'x', profileSlug: `t35-${t}-${k}`, ...extra } }).then((a) => a.id);
          const req = (accountId: string, houseName: string, extra: Record<string, unknown> = {}) =>
            tx.editorVerificationRequest.create({ data: { accountId, houseName, status: 'approved', decidedAt: new Date('2026-06-01'), ...extra } });
          const twice = await mk('twice', { role: 'editor', verified: true });
          await req(twice, 'Ancien nom', { decidedAt: new Date('2026-01-01'), website: 'https://ancien.example' });
          await req(twice, 'Nom récent', { website: 'https://recent.example' });
          const pending = await mk('pending', { role: 'editor' });
          await req(pending, 'En attente', { status: 'pending', decidedAt: null });
          const member = await mk('member'); // approved, then back to member: not a publisher account
          await req(member, 'Maison passée');
          const gone = await mk('gone', { role: 'editor', verified: true, deletedAt: new Date() });
          await req(gone, 'Maison effacée');
          const housed = await mk('housed', { role: 'editor', verified: true });
          await req(housed, 'Nom de la demande');
          await tx.publisherHouse.create({ data: { accountId: housed, name: 'Nom actuel' } });

          await tx.$executeRawUnsafe(backfill);
          const read = async (id: string) => tx.publisherHouse.findUnique({ where: { accountId: id }, select: { name: true, website: true } });
          throw new Rollback({ twice: await read(twice), pending: await read(pending), member: await read(member), gone: await read(gone), housed: await read(housed) });
        },
        { timeout: 20000 },
      );
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
      result = e.result as typeof result;
    }
    expect(result).toEqual({
      twice: { name: 'Nom récent', website: 'https://recent.example' },
      pending: null,
      member: null,
      gone: null,
      housed: { name: 'Nom actuel', website: null },
    });
    expect(await prisma.account.count({ where: { email: { startsWith: `t35-${t}` } } })).toBe(0); // nothing kept
  });
});

describe('Task 35: approving an access request founds the house (real Postgres)', () => {
  maybe('a member\'s approved request: the house is born with its name and site', async () => {
    const member = await account('member');
    const req = await editeur().request(member, { houseName: ' Éditions du Lotus ', website: 'https://lotus.example' });
    expect(await houseOf(member)).toBeNull();
    await admin().decide(req.id, adminId, { decision: 'verify' });
    expect(await houseOf(member)).toMatchObject({ name: 'Éditions du Lotus', website: 'https://lotus.example', pendingName: null });
    await expect(houseNameOf(prisma as never, member)).resolves.toBe('Éditions du Lotus');
  });

  maybe('a rejected request founds nothing', async () => {
    const member = await account('rejected');
    const req = await editeur().request(member, { houseName: 'Maison refusée' });
    await admin().decide(req.id, adminId, { decision: 'reject', reason: 'Site introuvable' });
    expect(await houseOf(member)).toBeNull();
  });

  maybe('an admin-added account gets its house in the same transaction; a refused add (staff) writes none', async () => {
    const added = await publisher('added', 'Éditions Kaze');
    expect(await houseOf(added)).toMatchObject({ name: 'Éditions Kaze' });
    const staff = await account('staff', { role: 'maintainer' });
    await expect(admin().add(adminId, { accountId: staff, houseName: 'X' })).rejects.toThrow();
    expect(await houseOf(staff)).toBeNull();
  });
});

describe('Task 35: a house name change (real Postgres)', () => {
  maybe('pending, then validated: the new name everywhere, one log row in the admin\'s log, the publisher notified', async () => {
    const ed = await publisher('rename', 'Maison Kodama');
    const asked = await houses().requestNameChange(ed, '  Kodama Manga ');
    expect(asked.house).toMatchObject({ name: 'Maison Kodama', pendingName: 'Kodama Manga' });
    await expect(houseNameOf(prisma as never, ed)).resolves.toBe('Maison Kodama'); // not before the decision

    const listed = await admin().list(parseAdminListQuery({ nameChange: 'yes' }, EDITOR_ACCOUNTS_LIST_SPEC));
    expect(listed.items.filter((i) => i.accountId === ed)).toEqual([expect.objectContaining({ houseName: 'Maison Kodama', pendingHouseName: 'Kodama Manga', status: 'approved' })]);
    expect((await admin().counts()).pendingNames).toBeGreaterThanOrEqual(1);

    const done = await houses().decideName(ed, adminId, { decision: 'approve', name: 'Kodama Manga' });
    expect(done.house).toMatchObject({ name: 'Kodama Manga', pendingName: null, pendingNameAt: null });
    await expect(houseNameOf(prisma as never, ed)).resolves.toBe('Kodama Manga');
    expect((await logOf(adminId, 'house_name_decided')).filter((l) => l.targetId === ed)).toEqual([
      expect.objectContaining({ targetType: 'account', metadata: { action: 'approve', from: 'Maison Kodama', to: 'Kodama Manga' } }),
    ]);
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: ed, type: 'editor_verification', message: 'Le nouveau nom de votre maison est validé.' }));
    const after = await admin().list(parseAdminListQuery({ nameChange: 'yes' }, EDITOR_ACCOUNTS_LIST_SPEC));
    expect(after.items.some((i) => i.accountId === ed)).toBe(false);
  });

  maybe('refused: the name stays, the request is cleared, the reason is logged and sent', async () => {
    const ed = await publisher('refuse', 'Atelier Hoshi');
    await houses().requestNameChange(ed, 'Hoshi Comics');
    await houses().decideName(ed, adminId, { decision: 'refuse', name: 'Hoshi Comics', reason: 'Nom déjà pris' });
    expect(await houseOf(ed)).toMatchObject({ name: 'Atelier Hoshi', pendingName: null, pendingNameAt: null });
    expect((await logOf(adminId, 'house_name_decided')).filter((l) => l.targetId === ed)).toEqual([
      expect.objectContaining({ metadata: { action: 'refuse', from: 'Atelier Hoshi', to: 'Hoshi Comics', reason: 'Nom déjà pris' } }),
    ]);
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: ed, message: 'Le nouveau nom de votre maison est refusé : Nom déjà pris' }));
  });

  maybe('a stale decision is a 409 and writes nothing: the name was replaced, or the request cancelled, since the admin opened it', async () => {
    const ed = await publisher('stale', 'Maison Sora');
    await houses().requestNameChange(ed, 'Sora Éditions');
    await houses().requestNameChange(ed, 'Éditions Sora'); // replaced while the admin looked at the first
    await expect(houses().decideName(ed, adminId, { decision: 'approve', name: 'Sora Éditions' })).rejects.toThrow(ConflictException);
    expect(await houseOf(ed)).toMatchObject({ name: 'Maison Sora', pendingName: 'Éditions Sora' });

    await houses().cancelNameChange(ed);
    await expect(houses().decideName(ed, adminId, { decision: 'refuse', name: 'Éditions Sora', reason: 'X' })).rejects.toThrow(ConflictException);
    expect(await houseOf(ed)).toMatchObject({ name: 'Maison Sora', pendingName: null });
    expect((await logOf(adminId, 'house_name_decided')).filter((l) => l.targetId === ed)).toEqual([]);
  });

  maybe('two admins at once: one decision lands, the other is a 409', async () => {
    const ed = await publisher('race', 'Maison Umi');
    await houses().requestNameChange(ed, 'Umi Manga');
    const results = await Promise.allSettled([
      houses().decideName(ed, adminId, { decision: 'approve', name: 'Umi Manga' }),
      houses().decideName(ed, adminId, { decision: 'refuse', name: 'Umi Manga', reason: 'Doublon' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason)).toEqual([expect.any(ConflictException)]);
    expect((await logOf(adminId, 'house_name_decided')).filter((l) => l.targetId === ed)).toHaveLength(1);
  });

  maybe('the site and presentation save directly; an admin has no house', async () => {
    const ed = await publisher('edit', 'Maison Kumo');
    const r = await houses().update(ed, { website: 'https://kumo.example', description: 'Seinen et josei.' });
    expect(r.house).toMatchObject({ name: 'Maison Kumo', website: 'https://kumo.example', description: 'Seinen et josei.' });
    await expect(houses().get(adminId)).resolves.toEqual({ house: null });
  });
});
