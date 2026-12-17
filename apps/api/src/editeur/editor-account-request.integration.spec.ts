/**
 * Task 26 against a REAL Postgres: a member asks for the publisher space, an admin approves it (the role change and
 * its audit land in the decision's transaction, a wrong role rolls everything back), and an admin adds a publisher
 * account directly. The partial unique index, the rollback and the AD-10 triggers cannot be proven with a mock.
 * Skips when the database is unreachable. The E&P database is on :5436; never point this at :5433.
 */
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { EditeurService } from './editeur.service';
import { EditorAccountsAdminService } from './editor-accounts-admin.service';
import { dbUnreachable } from '../prisma/db-gate';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const accountIds: string[] = [];
let adminId = '';
const notifications = { create: jest.fn().mockResolvedValue(null) };
const editeur = () => new EditeurService(prisma as never);
const admin = () => new EditorAccountsAdminService(prisma as never, notifications as never);

async function account(k: string, extra: Record<string, unknown> = {}) {
  const a = await prisma.account.create({
    data: { displayName: `T26 ${k}`, email: `t26-${tag}-${k}@example.test`, passwordHash: 'x', profileSlug: `t26-${tag}-${k}`, ...extra },
  });
  accountIds.push(a.id);
  return a.id;
}
const roleOf = (id: string) => prisma.account.findUniqueOrThrow({ where: { id }, select: { role: true, verified: true } });
const auditsOf = (id: string) => prisma.roleChangeAudit.findMany({ where: { userId: id } });
const logOf = (actorId: string, action: string) => prisma.userActionLog.findMany({ where: { actorId, action } });

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('editor-account-request.integration');
    return;
  }
  adminId = await account('admin', { role: 'admin' });
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    await prisma.userActionLog.deleteMany({ where: { OR: [{ actorId: { in: accountIds } }, { targetId: { in: accountIds } }] } });
    await prisma.roleChangeAudit.deleteMany({ where: { userId: { in: accountIds } } });
    await prisma.editorVerificationRequest.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
  }
  await prisma.$disconnect();
});

const maybe = (name: string, fn: () => Promise<void>) => it(name, async () => (dbAvailable ? fn() : undefined), 30000);

describe('Task 26: a member requests the publisher space (real Postgres)', () => {
  maybe('a member files a request (one pending at most), and its approval makes them a verified editor, audited', async () => {
    const member = await account('member');
    const req = await editeur().request(member, { houseName: ' Éditions du Lotus ' });
    expect(req).toMatchObject({ houseName: 'Éditions du Lotus', status: 'pending' });
    // A member's own request is logged as before: the member as actor, no target.
    expect(await logOf(member, 'editor_verification_requested')).toEqual([expect.objectContaining({ targetType: null, targetId: null, metadata: null })]);
    await expect(editeur().request(member, { houseName: 'Encore' })).rejects.toThrow(ConflictException);
    expect(await editeur().access(member)).toMatchObject({ verified: false, request: { id: req.id, status: 'pending' } });

    const item = await admin().decide(req.id, adminId, { decision: 'verify' });
    expect(item).toMatchObject({ status: 'approved', decidedByName: 'T26 admin' });
    expect(await roleOf(member)).toEqual({ role: 'editor', verified: true });
    expect(await auditsOf(member)).toEqual([
      expect.objectContaining({ oldRole: 'utilisateur', newRole: 'editor', changedBy: adminId, reason: "Demande d'accès à l'espace édition approuvée" }),
    ]);
    // AD-10: the role change and the decision are both in the admin's log (their triggers), written once each.
    expect(await logOf(adminId, 'role_change')).toEqual([expect.objectContaining({ targetId: member })]);
    expect((await logOf(adminId, 'editor_verification_decided')).filter((r) => r.targetId === member)).toHaveLength(1);
    expect(await editeur().access(member)).toMatchObject({ verified: true });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: member, type: 'editor_verification' }));
  });

  maybe('a rejection never changes the role', async () => {
    const member = await account('rejected');
    const req = await editeur().request(member, { houseName: 'Maison refusée' });
    await admin().decide(req.id, adminId, { decision: 'reject', reason: 'Site introuvable' });
    expect(await roleOf(member)).toEqual({ role: 'utilisateur', verified: false });
    expect(await auditsOf(member)).toEqual([]);
  });

  maybe('a member who became staff before the decision: 409, and the request stays pending (rolled back)', async () => {
    const member = await account('promoted');
    const req = await editeur().request(member, { houseName: 'Maison promue' });
    await prisma.account.update({ where: { id: member }, data: { role: 'maintainer' } });
    await expect(admin().decide(req.id, adminId, { decision: 'verify' })).rejects.toThrow(ConflictException);
    expect(await prisma.editorVerificationRequest.findUniqueOrThrow({ where: { id: req.id } })).toMatchObject({ status: 'pending', decidedById: null });
    expect(await roleOf(member)).toEqual({ role: 'maintainer', verified: false });
    expect(await auditsOf(member)).toEqual([]);
  });

  maybe('staff never file a request', async () => {
    const staff = await account('staff', { role: 'maintainer' });
    await expect(editeur().request(staff, { houseName: 'X' })).rejects.toThrow();
  });
});

describe('Task 26: an admin adds a publisher account (real Postgres)', () => {
  maybe('a member: an approved request and a verified editor in one go, logged as the admin\'s request and decision', async () => {
    const member = await account('added');
    const item = await admin().add(adminId, { accountId: member, houseName: 'Éditions Lotus', website: 'https://lotus.example.fr', note: 'Rencontrée au salon' });
    expect(item).toMatchObject({ accountId: member, houseName: 'Éditions Lotus', status: 'approved', decidedByName: 'T26 admin', decisionNote: 'Rencontrée au salon' });
    expect(await roleOf(member)).toEqual({ role: 'editor', verified: true });
    expect(await auditsOf(member)).toEqual([expect.objectContaining({ changedBy: adminId, reason: "Compte éditeur ajouté par l'administration" })]);
    // Fix round 1: the history stays truthful. The member made no request: nothing in their name; the admin's log holds
    // the request and the decision, both on the member's account.
    expect(await logOf(member, 'editor_verification_requested')).toEqual([]);
    expect(await logOf(adminId, 'editor_verification_requested')).toEqual([expect.objectContaining({ targetType: 'account', targetId: member, metadata: null })]);
    expect((await logOf(adminId, 'editor_verification_decided')).filter((r) => r.targetId === member)).toEqual([
      expect.objectContaining({ metadata: { status: 'approved' } }),
    ]);
  });

  maybe('an unverified editor is verified without a role change', async () => {
    const editor = await account('unverified', { role: 'editor' });
    await admin().add(adminId, { accountId: editor, houseName: 'Maison K' });
    expect(await roleOf(editor)).toEqual({ role: 'editor', verified: true });
    expect(await auditsOf(editor)).toEqual([]);
  });

  maybe('409 with a pending request or an already verified editor; 400 for staff; 404 for a deleted account; nothing written', async () => {
    const pending = await account('pending');
    await editeur().request(pending, { houseName: 'En attente' });
    await expect(admin().add(adminId, { accountId: pending, houseName: 'Doublon' })).rejects.toThrow('Une demande est déjà en attente : traitez-la dans la liste.');
    expect(await roleOf(pending)).toEqual({ role: 'utilisateur', verified: false });
    expect(await prisma.editorVerificationRequest.count({ where: { accountId: pending } })).toBe(1);

    const verified = await account('verified', { role: 'editor', verified: true });
    await expect(admin().add(adminId, { accountId: verified, houseName: 'X' })).rejects.toThrow('Compte déjà vérifié');
    const staff = await account('staff-add', { role: 'maintainer' });
    await expect(admin().add(adminId, { accountId: staff, houseName: 'X' })).rejects.toThrow(BadRequestException);
    const gone = await account('gone', { deletedAt: new Date() });
    await expect(admin().add(adminId, { accountId: gone, houseName: 'X' })).rejects.toThrow(NotFoundException);
    expect(await prisma.editorVerificationRequest.count({ where: { accountId: { in: [verified, staff, gone] } } })).toBe(0);
  });
});
