/**
 * Task 24: a publisher's « À repérer » list, against a real Postgres. The guard admits a verified editor and an admin,
 * refuses an unverified editor and a member; add is idempotent and refuses a work that is not public (or withdrawn from
 * the editor space, CS-11); GET /catalog honours `reperees=1` only for a viewer who may scout.
 * Skips when the database is unreachable. The E&P database is on :5436; never point this at :5433.
 */
import { randomUUID } from 'node:crypto';
import { ExecutionContext, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaClient, type Role } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { EditeurService } from './editeur.service';
import { EditeurController } from './editeur.controller';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CatalogService } from '../catalog/catalog.service';
import { CatalogController } from '../catalog/catalog.controller';
import { dbUnreachable } from '../prisma/db-gate';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const ids = { editor: '', unverified: '', member: '', admin: '' };
const works = { a: '', b: '', draft: '', revoked: '', optedOut: '' };

const account = (key: string, role: Role, verified: boolean) =>
  prisma.account.create({ data: { displayName: `T24 ${key} ${tag}`, email: `t24-${key}-${tag}@example.test`, passwordHash: 'x', profileSlug: `t24-${key}-${tag}`, role, verified } });
const work = (key: string, data: Record<string, unknown> = {}) =>
  prisma.work.create({ data: { slug: `t24-${tag}-${key}`, title: `T24 ${key} ${tag}`, genre: 'Seinen', publishedAt: new Date(), audienceRating: 'Tous publics', ...data } });

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('scouted-works.integration');
    return;
  }
  ids.editor = (await account('ed', 'editor', true)).id;
  ids.unverified = (await account('unv', 'editor', false)).id;
  ids.member = (await account('mem', 'utilisateur', false)).id;
  ids.admin = (await account('adm', 'admin', false)).id;
  works.a = (await work('a')).id;
  works.b = (await work('b')).id;
  works.draft = (await work('draft', { publishedAt: null })).id;
  works.revoked = (await work('rev', { moderationStatus: 'hidden' })).id;
  works.optedOut = (await work('opt', { rightsOptOuts: ['espace_editeurs'] })).id;
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    await prisma.scoutedWork.deleteMany({ where: { editorId: { in: Object.values(ids) } } });
    await prisma.work.deleteMany({ where: { id: { in: Object.values(works) } } });
    await prisma.account.deleteMany({ where: { id: { in: Object.values(ids) } } });
  }
  await prisma.$disconnect();
});

const svc = () => new EditeurService(prisma as never);

it('the guard, from the database: a verified editor and an admin pass, an unverified editor and a member are refused', async () => {
  if (!dbAvailable) return;
  const guard = (accountId: string) =>
    new RolesGuard(new Reflector(), prisma as never).canActivate({
      switchToHttp: () => ({ getRequest: () => ({ accountId }) }),
      getHandler: () => EditeurController.prototype.scout,
      getClass: () => EditeurController,
    } as unknown as ExecutionContext);
  await expect(guard(ids.editor)).resolves.toBe(true);
  await expect(guard(ids.admin)).resolves.toBe(true);
  await expect(guard(ids.unverified)).rejects.toBeInstanceOf(ForbiddenException);
  await expect(guard(ids.member)).rejects.toBeInstanceOf(ForbiddenException);
});

it('add (idempotent), list newest first with the card fields, state, remove (idempotent)', async () => {
  if (!dbAvailable) return;
  const s = svc();
  await s.scout(ids.editor, works.a);
  await s.scout(ids.editor, works.a); // a second click is a no-op, not a duplicate or an error
  await s.scout(ids.editor, works.b);
  expect(await prisma.scoutedWork.count({ where: { editorId: ids.editor } })).toBe(2);

  const list = await s.scouted(ids.editor, '1');
  expect(list.items.map((w) => w.id)).toEqual([works.b, works.a]);
  expect(list).toMatchObject({ total: 2, page: 1, totalPages: 1 });
  expect(list.items[0]).toEqual({
    id: works.b, slug: `t24-${tag}-b`, title: `T24 b ${tag}`, genre: 'Seinen', chapterCount: 0, likeCount: 0, complete: false, format: 'Manga', cover: null, is18plus: false,
  });
  expect(await s.isScouted(ids.editor, works.a)).toBe(true);
  expect(await s.isScouted(ids.member, works.a)).toBe(false); // private to its owner

  await s.unscout(ids.editor, works.a);
  await s.unscout(ids.editor, works.a);
  expect((await s.scouted(ids.editor)).items.map((w) => w.id)).toEqual([works.b]);
  expect(await s.isScouted(ids.editor, works.a)).toBe(false);
});

it('refuses a work that is not public, or withdrawn from the editor space', async () => {
  if (!dbAvailable) return;
  for (const id of [works.draft, works.revoked, works.optedOut, randomUUID()]) {
    await expect(svc().scout(ids.editor, id)).rejects.toBeInstanceOf(NotFoundException);
  }
  expect(await prisma.scoutedWork.count({ where: { editorId: ids.editor, workId: { in: [works.draft, works.revoked, works.optedOut] } } })).toBe(0);
});

it('a pick revoked after it was added leaves the list (and its count)', async () => {
  if (!dbAvailable) return;
  const s = svc();
  await s.scout(ids.admin, works.a);
  await prisma.work.update({ where: { id: works.a }, data: { moderationStatus: 'hidden' } });
  try {
    expect(await s.scouted(ids.admin)).toMatchObject({ items: [], total: 0 });
  } finally {
    await prisma.work.update({ where: { id: works.a }, data: { moderationStatus: 'visible' } });
  }
});

it('GET /catalog?reperees=1 filters on the viewer\'s picks for a verified editor and an admin, and is ignored for anyone else', async () => {
  if (!dbAvailable) return;
  await svc().scout(ids.editor, works.b);
  await svc().scout(ids.admin, works.a);
  const redis = { get: async () => null, set: async () => 'OK' };
  const catalog = new CatalogController(new CatalogService(prisma as never, redis as never), { discoveryHidden: async () => null } as never);
  const as = (accountId?: string) => catalog.catalog({ reperees: '1' }, { accountId } as never);

  expect((await as(ids.editor)).items.map((w) => w.id)).toEqual([works.b]);
  expect((await as(ids.admin)).items.map((w) => w.id)).toEqual([works.a]);

  const plain = await catalog.catalog({}, {} as never);
  for (const viewer of [ids.member, ids.unverified, undefined]) {
    expect((await as(viewer)).total).toBe(plain.total);
  }
});
