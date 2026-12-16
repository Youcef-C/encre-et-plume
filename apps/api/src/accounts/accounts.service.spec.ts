import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ACCOUNT_SEARCH_MAX } from '@encre-et-plume/shared';
import { AccountsService, type UsersQuery } from './accounts.service';
import { PrismaService } from '../prisma/prisma.service';
import { MediaService } from '../media/media.service';
import type { ConnectionsService } from '../connections/connections.service';
import type { BlocksService } from '../blocks/blocks.service';

const BASE_ACCOUNT = {
  id: 'cuid-1',
  displayName: 'Yuki Moreau',
  email: 'yuki@test.com',
  passwordHash: 'hash',
  role: 'utilisateur' as const,
  verified: false,
  profileSlug: 'yuki-moreau',
  avatar: null,
  preferences: { theme: 'system' },
  createdAt: new Date('2026-01-01'),
  birthdate: null, // DR-10: null = not yet declared
};

const READY_MEDIA = {
  id: 'media-1',
  kind: 'avatar' as const,
  status: 'ready' as const,
  visibility: 'public' as const,
  width: 320,
  height: 320,
  variants: { orig: 'https://cdn/orig', web: 'https://cdn/web.webp', thumb: 'https://cdn/thumb.webp' },
  createdAt: '2026-06-01T00:00:00.000Z',
};

describe('AccountsService', () => {
  let service: AccountsService;
  let prisma: {
    account: { findUnique: jest.Mock; update: jest.Mock; findMany: jest.Mock; count: jest.Mock };
    roleChangeAudit: { create: jest.Mock };
    workCreator?: { groupBy: jest.Mock };
    $queryRaw: jest.Mock;
    $transaction: jest.Mock;
  };
  let media: { getForOwner: jest.Mock; deleteOwnerAvatarMedia: jest.Mock };

  let connections: { connectedIds: jest.Mock };
  let blocks: { blockedPairIds: jest.Mock };

  beforeEach(() => {
    prisma = {
      account: { findUnique: jest.fn(), update: jest.fn(), findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      roleChangeAudit: { create: jest.fn().mockResolvedValue({}) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'a1' }, { id: 'a2' }]), // two admins by default
      $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    media = { getForOwner: jest.fn().mockResolvedValue(READY_MEDIA), deleteOwnerAvatarMedia: jest.fn().mockResolvedValue(undefined) };
    connections = { connectedIds: jest.fn().mockResolvedValue(new Set<string>()) };
    blocks = { blockedPairIds: jest.fn().mockResolvedValue(new Set<string>()) };
    service = new AccountsService(
      prisma as unknown as PrismaService,
      media as unknown as MediaService,
      connections as unknown as ConnectionsService,
      blocks as unknown as BlocksService,
    );
  });

  it('F-17: toSummary includes onboarded:false (hardcoded like needsCguReconsent)', async () => {
    prisma.account.findUnique.mockResolvedValue(BASE_ACCOUNT);
    prisma.account.update.mockResolvedValue(BASE_ACCOUNT);
    const result = await service.updateRole('cuid-1', 'editor');
    expect(result.onboarded).toBe(false);
  });

  it('updates role and returns AccountSummary (BE-AC4, BE-AC7)', async () => {
    const updated = { ...BASE_ACCOUNT, role: 'editor' as const, verified: false };
    prisma.account.findUnique.mockResolvedValue(BASE_ACCOUNT);
    prisma.account.update.mockResolvedValue(updated);

    const result = await service.updateRole('cuid-1', 'editor', 'admin-1', 'Vérifié par la rédaction');

    expect(prisma.account.update).toHaveBeenCalledWith({
      where: { id: 'cuid-1' },
      data: { role: 'editor' },
    });
    expect(prisma.roleChangeAudit.create).toHaveBeenCalledWith({
      data: { userId: 'cuid-1', oldRole: 'utilisateur', newRole: 'editor', changedBy: 'admin-1', reason: 'Vérifié par la rédaction' },
    });
    expect(result.role).toBe('editor');
    expect(result.verified).toBe(false);
  });

  it('throws NotFoundException for unknown account id (BE-AC5 404 branch)', async () => {
    prisma.account.findUnique.mockResolvedValue(null);
    await expect(service.updateRole('bad-id', 'admin')).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('AD-1: role change guards', () => {
    it('refuses to demote the last admin and writes nothing', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, role: 'admin' });
      prisma.$queryRaw.mockResolvedValue([{ id: 'cuid-1' }]);
      await expect(service.updateRole('cuid-1', 'utilisateur', 'cuid-1')).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.account.update).not.toHaveBeenCalled();
      expect(prisma.roleChangeAudit.create).not.toHaveBeenCalled();
    });

    it('lets an admin step down when another admin remains', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, role: 'admin' });
      prisma.account.update.mockResolvedValue({ ...BASE_ACCOUNT, role: 'utilisateur' });
      const result = await service.updateRole('cuid-1', 'utilisateur', 'cuid-1');
      expect(result.role).toBe('utilisateur');
    });

    it('is a no-op (no write, no audit row) when the role does not change', async () => {
      prisma.account.findUnique.mockResolvedValue(BASE_ACCOUNT);
      await service.updateRole('cuid-1', 'utilisateur', 'admin-1');
      expect(prisma.account.update).not.toHaveBeenCalled();
      expect(prisma.roleChangeAudit.create).not.toHaveBeenCalled();
    });
  });

  describe('AD-1: listUsers', () => {
    const query = (over: Partial<UsersQuery> = {}, filters: UsersQuery['filters'] = {}): UsersQuery => ({ sort: 'createdAt', dir: 'desc', page: 1, size: 25, ...over, filters });
    const where = () => prisma.account.findMany.mock.calls[0][0].where;
    beforeEach(() => {
      prisma.account.findMany.mockResolvedValue([{ ...BASE_ACCOUNT, emailVerifiedAt: new Date('2026-01-02'), sanctions: [] }]);
      prisma.account.count.mockResolvedValue(41);
      jest.spyOn(service, 'countsFor').mockResolvedValue(new Map([['cuid-1', { worksPublished: 3, reportsOpen: 2 }]]));
    });

    it('answers {items,total,page,size} with the row fields and the live counts', async () => {
      const res = await service.listUsers(query({ page: 3, size: 50 }));
      expect(res).toMatchObject({ total: 41, page: 3, size: 50 });
      expect(prisma.account.findMany.mock.calls[0][0]).toMatchObject({ skip: 100, take: 50 });
      expect(res.items[0]).toEqual({
        id: 'cuid-1', displayName: 'Yuki Moreau', email: 'yuki@test.com', role: 'utilisateur', slug: 'yuki-moreau', avatarUrl: null,
        createdAt: '2026-01-01T00:00:00.000Z', status: 'active', emailVerified: true, publisherVerified: false, worksPublished: 3, reportsOpen: 2,
        sanctionTypes: [], banReason: null, bannedAt: null, suspendedUntil: null,
      });
    });

    it('maps each sort to its column, with the id as tie-break', async () => {
      await service.listUsers(query({ sort: 'name', dir: 'asc' }));
      expect(prisma.account.findMany.mock.calls[0][0].orderBy).toEqual([{ displayName: 'asc' }, { id: 'asc' }]);
      await service.listUsers(query({ sort: 'createdAt', dir: 'desc' }));
      expect(prisma.account.findMany.mock.calls[1][0].orderBy).toEqual([{ createdAt: 'desc' }, { id: 'asc' }]);
    });

    it('filters by roles, verification flags and search (name, e-mail, profile address)', async () => {
      await service.listUsers(query({ q: ' yuki ' }, { role: ['admin', 'editor'], emailVerified: ['yes'], publisherVerified: ['no'] }));
      expect(where()).toEqual({
        deletedAt: null,
        role: { in: ['admin', 'editor'] },
        emailVerifiedAt: { not: null },
        verified: false,
        AND: [{ OR: [{ displayName: { contains: 'yuki', mode: 'insensitive' } }, { email: { contains: 'yuki', mode: 'insensitive' } }, { profileSlug: { contains: 'yuki', mode: 'insensitive' } }] }],
      });
    });

    it('AD-6: filters by status and shows the active ban reason', async () => {
      prisma.account.findMany.mockResolvedValue([{ ...BASE_ACCOUNT, bannedAt: new Date('2026-12-01'), emailVerifiedAt: null, sanctions: [{ type: 'ban', reason: 'Harcèlement', endsAt: null }] }]);
      const res = await service.listUsers(query({}, { status: ['banned'] }));
      expect(where()).toEqual({ deletedAt: null, AND: [{ OR: [{ bannedAt: { not: null } }] }] });
      expect(res.items[0]).toMatchObject({ status: 'banned', banReason: 'Harcèlement', bannedAt: '2026-12-01T00:00:00.000Z', sanctionTypes: ['ban'] });
    });

    it('bounds createdAt by Paris days, the « to » day inclusive through 23:59:59', async () => {
      await service.listUsers(query({}, { createdFrom: ['2026-07-01'], createdTo: ['2026-07-31'] }));
      expect(where().createdAt).toEqual({ gte: new Date('2026-06-30T22:00:00.000Z'), lt: new Date('2026-07-31T22:00:00.000Z') });
      await service.listUsers(query({}, { createdFrom: ['2026-01-15'], createdTo: ['2026-01-15'] }));
      expect(prisma.account.findMany.mock.calls[1][0].where.createdAt).toEqual({ gte: new Date('2026-01-14T23:00:00.000Z'), lt: new Date('2026-01-15T23:00:00.000Z') });
    });

    it.each([
      ['role', ['king']],
      ['status', ['gone']],
      ['emailVerified', ['maybe']],
      ['publisherVerified', ['yes', 'no']],
      ['createdFrom', ['2026-02-31']],
      ['createdFrom', ['2026-13-01']],
      ['createdFrom', ['2026-00-10']],
      ['createdTo', ['2026-01-32']],
      ['createdTo', ['yesterday']],
    ])('rejects an unknown %s value with a 400', async (key, vals) => {
      await expect(service.listUsers(query({}, { [key]: vals }))).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.account.findMany).not.toHaveBeenCalled();
    });
  });

  describe('AD-1: countsFor', () => {
    it('is empty for no ids and zero-fills accounts without rows', async () => {
      expect((await service.countsFor([])).size).toBe(0);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      prisma.workCreator = { groupBy: jest.fn().mockResolvedValue([{ accountId: 'a', _count: { _all: 2 } }]) };
      prisma.$queryRaw.mockResolvedValue([{ id: 'b', n: 4 }]);
      expect(await service.countsFor(['a', 'b'])).toEqual(new Map([['a', { worksPublished: 2, reportsOpen: 0 }], ['b', { worksPublished: 0, reportsOpen: 4 }]]));
    });
  });

  describe('AD-1: userDetail', () => {
    const mockDetail = () => {
      jest.spyOn(service, 'usersRange').mockResolvedValue([{ id: 'cuid-1', displayName: 'Yuki Moreau', email: 'yuki@test.com', role: 'utilisateur', slug: 'yuki-moreau', avatarUrl: null, createdAt: '2026-01-01T00:00:00.000Z', status: 'warned', emailVerified: true, publisherVerified: false, worksPublished: 1, reportsOpen: 2, sanctionTypes: ['warning'], banReason: null, bannedAt: null, suspendedUntil: null }]);
      Object.assign(prisma, {
        account: { ...prisma.account, findUnique: jest.fn().mockResolvedValue({ emailVerifiedAt: new Date('2026-01-02') }) },
        sanction: { findMany: jest.fn().mockResolvedValue([{ id: 's1', type: 'warning', reason: 'Spam', endsAt: null }]), count: jest.fn().mockResolvedValue(4) },
        workCreator: { findMany: jest.fn().mockResolvedValue([{ work: { id: 'w1', title: 'Kuro', slug: 'kuro', publishedAt: new Date('2026-02-01') } }]) },
        project: { findMany: jest.fn().mockResolvedValue([{ id: 'p1', title: 'Brouillon', slug: null }]), count: jest.fn().mockResolvedValue(1) },
        follow: { count: jest.fn().mockResolvedValue(7) },
        report: { count: jest.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(5) },
        comment: { findMany: jest.fn().mockResolvedValue([]) },
        review: { findMany: jest.fn().mockResolvedValue([]) },
        message: { findMany: jest.fn().mockResolvedValue([]) },
        illustration: { findMany: jest.fn().mockResolvedValue([]) },
      });
    };

    it('adds the counts, the active sanctions, the works and the projects to the row', async () => {
      mockDetail();
      const d = await service.userDetail('cuid-1');
      expect(d).toMatchObject({
        id: 'cuid-1',
        status: 'warned',
        emailVerifiedAt: '2026-01-02T00:00:00.000Z',
        activeSanctions: [{ id: 's1', type: 'warning', reason: 'Spam', endsAt: null }],
        counts: { worksPublished: 1, projects: 1, followers: 7, reportsFiled: 3, reportsReceived: 5, sanctions: 4 },
        works: [{ id: 'w1', title: 'Kuro', slug: 'kuro', publishedAt: '2026-02-01T00:00:00.000Z' }],
        projects: [{ id: 'p1', title: 'Brouillon', slug: null }],
      });
      const q = (prisma as unknown as { project: { findMany: jest.Mock } }).project.findMany.mock.calls[0][0];
      expect(q.take).toBe(50);
    });

    it('404 « Compte introuvable. » for an unknown or deleted account', async () => {
      jest.spyOn(service, 'usersRange').mockResolvedValue([]);
      await expect(service.userDetail('nope')).rejects.toThrow(new NotFoundException('Compte introuvable.'));
    });
  });

  describe('DR-10: isAdult derivation', () => {
    it('returns isAdult: null when birthdate is not on file', async () => {
      prisma.account.findUnique.mockResolvedValue(BASE_ACCOUNT);
      prisma.account.update.mockResolvedValue(BASE_ACCOUNT);
      const result = await service.updateRole('cuid-1', 'editor');
      expect(result.isAdult).toBeNull();
    });

    it('returns isAdult: true for an adult birthdate', async () => {
      const updated = { ...BASE_ACCOUNT, birthdate: new Date('1990-01-01') };
      prisma.account.findUnique.mockResolvedValue(BASE_ACCOUNT);
      prisma.account.update.mockResolvedValue(updated);
      const result = await service.updateRole('cuid-1', 'editor');
      expect(result.isAdult).toBe(true);
    });
  });

  describe('DR-10 BE-9: setBirthdate', () => {
    it('persists the birthdate as a Date and returns the refreshed AccountSummary with recomputed isAdult', async () => {
      const updated = { ...BASE_ACCOUNT, birthdate: new Date('1990-01-01') };
      prisma.account.update.mockResolvedValue(updated);

      const result = await service.setBirthdate('cuid-1', '1990-01-01');

      expect(prisma.account.update).toHaveBeenCalledWith({
        where: { id: 'cuid-1' },
        data: { birthdate: new Date('1990-01-01') },
      });
      expect(result.isAdult).toBe(true);
    });

    it('recomputes isAdult: false for a minor birthdate', async () => {
      const now = new Date();
      const minorBirthdate = new Date(now.getFullYear() - 10, now.getMonth(), now.getDate());
      prisma.account.update.mockResolvedValue({ ...BASE_ACCOUNT, birthdate: minorBirthdate });

      const result = await service.setBirthdate('cuid-1', minorBirthdate.toISOString().slice(0, 10));

      expect(result.isAdult).toBe(false);
    });
  });

  describe('getBirthdate', () => {
    it('returns the caller own birthdate formatted as YYYY-MM-DD', async () => {
      prisma.account.findUnique.mockResolvedValue({ birthdate: new Date('1990-01-01') });

      const result = await service.getBirthdate('cuid-1');

      expect(result).toEqual({ birthdate: '1990-01-01' });
    });

    it('returns birthdate: null when not yet declared', async () => {
      prisma.account.findUnique.mockResolvedValue({ birthdate: null });

      const result = await service.getBirthdate('cuid-1');

      expect(result).toEqual({ birthdate: null });
    });

    it('scopes the lookup to the given accountId only (never another account)', async () => {
      prisma.account.findUnique.mockResolvedValue({ birthdate: null });

      await service.getBirthdate('cuid-1');

      expect(prisma.account.findUnique).toHaveBeenCalledWith({ where: { id: 'cuid-1' }, select: { birthdate: true } });
    });

    it('throws NotFoundException for an unknown account id', async () => {
      prisma.account.findUnique.mockResolvedValue(null);
      await expect(service.getBirthdate('bad-id')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('F-6 + F-19: updatePreferences (merge, not overwrite)', () => {
    it('persists theme and returns AccountSummary with updated preference', async () => {
      prisma.account.findUnique.mockResolvedValue({ preferences: { theme: 'system', dmPolicy: 'requests' } });
      const updated = { ...BASE_ACCOUNT, preferences: { theme: 'dark', dmPolicy: 'requests' } };
      prisma.account.update.mockResolvedValue(updated);

      const result = await service.updatePreferences('cuid-1', { theme: 'dark' });

      expect(prisma.account.update).toHaveBeenCalledWith({
        where: { id: 'cuid-1' },
        data: { preferences: { theme: 'dark', dmPolicy: 'requests' } },
      });
      expect(result.preferences).toEqual({ theme: 'dark', dmPolicy: 'requests' });
      expect(result.id).toBe('cuid-1');
    });

    it('handles absent preferences column gracefully (defaults theme=system, dmPolicy=requests)', async () => {
      prisma.account.findUnique.mockResolvedValue({ preferences: null });
      const updated = { ...BASE_ACCOUNT, preferences: { theme: 'system' } };
      prisma.account.update.mockResolvedValue(updated);

      const result = await service.updatePreferences('cuid-1', { theme: 'system' });
      expect(result.preferences).toEqual({ theme: 'system', dmPolicy: 'requests' });
    });

    // J12 — the merge fix + F-19 field
    it('J12: setting dmPolicy preserves the stored theme (merge, not whole-JSON overwrite)', async () => {
      prisma.account.findUnique.mockResolvedValue({ preferences: { theme: 'dark' } });
      prisma.account.update.mockResolvedValue({ ...BASE_ACCOUNT, preferences: { theme: 'dark', dmPolicy: 'contacts' } });

      const result = await service.updatePreferences('cuid-1', { dmPolicy: 'contacts' });

      expect(prisma.account.update).toHaveBeenCalledWith({
        where: { id: 'cuid-1' },
        data: { preferences: { theme: 'dark', dmPolicy: 'contacts' } },
      });
      expect(result.preferences).toEqual({ theme: 'dark', dmPolicy: 'contacts' });
    });

    it('J12: setting theme preserves the stored dmPolicy', async () => {
      prisma.account.findUnique.mockResolvedValue({ preferences: { theme: 'system', dmPolicy: 'contacts' } });
      prisma.account.update.mockResolvedValue({ ...BASE_ACCOUNT, preferences: { theme: 'light', dmPolicy: 'contacts' } });

      const result = await service.updatePreferences('cuid-1', { theme: 'light' });

      expect(prisma.account.update).toHaveBeenCalledWith({
        where: { id: 'cuid-1' },
        data: { preferences: { theme: 'light', dmPolicy: 'contacts' } },
      });
      expect(result.preferences).toEqual({ theme: 'light', dmPolicy: 'contacts' });
    });

    it('J12: summary defaults dmPolicy to "requests" when the key is absent', async () => {
      prisma.account.findUnique.mockResolvedValue({ preferences: { theme: 'dark' } });
      prisma.account.update.mockResolvedValue({ ...BASE_ACCOUNT, preferences: { theme: 'dark' } });

      const result = await service.updatePreferences('cuid-1', { theme: 'dark' });
      expect(result.preferences.dmPolicy).toBe('requests');
    });

    it('rejects a body with neither theme nor dmPolicy (400)', async () => {
      await expect(service.updatePreferences('cuid-1', {})).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  // ── B8: setAvatar ─────────────────────────────────────────────────────────

  describe('F-10: setAvatar()', () => {
    it('sets Account.avatar to variants.web and returns AccountSummary on happy path', async () => {
      const updated = { ...BASE_ACCOUNT, avatar: 'https://cdn/web.webp' };
      prisma.account.update.mockResolvedValue(updated);

      const result = await service.setAvatar('cuid-1', 'media-1');

      expect(media.getForOwner).toHaveBeenCalledWith('cuid-1', 'media-1');
      expect(prisma.account.update).toHaveBeenCalledWith({
        where: { id: 'cuid-1' },
        data: { avatar: 'https://cdn/web.webp' },
      });
      expect(result.avatar).toBe('https://cdn/web.webp');
    });

    it('deletes prior avatar media after setting (RGPD: no orphaned bytes)', async () => {
      const updated = { ...BASE_ACCOUNT, avatar: 'https://cdn/web.webp' };
      prisma.account.update.mockResolvedValue(updated);

      await service.setAvatar('cuid-1', 'media-1');

      // Must clean up OTHER avatar media (id ≠ 'media-1')
      expect(media.deleteOwnerAvatarMedia).toHaveBeenCalledWith('cuid-1', 'media-1');
    });

    it('throws 400 when media kind is not avatar', async () => {
      media.getForOwner.mockResolvedValue({ ...READY_MEDIA, kind: 'cover' });

      await expect(service.setAvatar('cuid-1', 'media-1')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('throws 409 when media status is not ready (still pending/processing)', async () => {
      media.getForOwner.mockResolvedValue({ ...READY_MEDIA, status: 'pending' });

      await expect(service.setAvatar('cuid-1', 'media-1')).rejects.toBeInstanceOf(ConflictException);
    });

    it('propagates ForbiddenException from getForOwner (non-owner media)', async () => {
      const { ForbiddenException } = await import('@nestjs/common');
      media.getForOwner.mockRejectedValue(new ForbiddenException());

      await expect(service.setAvatar('cuid-1', 'other-media')).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  // ── F-10: deleteAvatar ────────────────────────────────────────────────────

  describe('F-10: deleteAvatar()', () => {
    it('deletes all owner avatar media, sets Account.avatar=null, returns AccountSummary', async () => {
      const updated = { ...BASE_ACCOUNT, avatar: null };
      prisma.account.update.mockResolvedValue(updated);

      const result = await service.deleteAvatar('cuid-1');

      expect(media.deleteOwnerAvatarMedia).toHaveBeenCalledWith('cuid-1');
      expect(prisma.account.update).toHaveBeenCalledWith({
        where: { id: 'cuid-1' },
        data: { avatar: null },
      });
      expect(result.avatar).toBeNull();
    });

    it('still clears Account.avatar even when deleteOwnerAvatarMedia returns without rows', async () => {
      media.deleteOwnerAvatarMedia.mockResolvedValue(undefined);
      const updated = { ...BASE_ACCOUNT, avatar: null };
      prisma.account.update.mockResolvedValue(updated);

      const result = await service.deleteAvatar('cuid-1');
      expect(result.avatar).toBeNull();
    });

    // ── ACID: null the column BEFORE deleting bytes — a crash in between must never
    //    leave Account.avatar pointing at a deleted S3 object ──

    it('nulls Account.avatar BEFORE deleting the media (no dangling URL on mid-crash)', async () => {
      const updated = { ...BASE_ACCOUNT, avatar: null };
      prisma.account.update.mockResolvedValue(updated);

      await service.deleteAvatar('cuid-1');

      const updateOrder = prisma.account.update.mock.invocationCallOrder[0];
      const deleteOrder = media.deleteOwnerAvatarMedia.mock.invocationCallOrder[0];
      expect(updateOrder).toBeLessThan(deleteOrder!);
    });

    it('still returns avatar=null when media cleanup fails (best-effort, like setAvatar)', async () => {
      const updated = { ...BASE_ACCOUNT, avatar: null };
      prisma.account.update.mockResolvedValue(updated);
      media.deleteOwnerAvatarMedia.mockRejectedValue(new Error('s3 down'));

      const result = await service.deleteAvatar('cuid-1');
      expect(result.avatar).toBeNull();
    });
  });

  describe('search (MC-13 reachable-user search)', () => {
    const acc = (id: string, dmPolicy?: string, name = `User ${id}`) => ({
      id,
      displayName: name,
      avatar: null,
      profileSlug: `slug-${id}`,
      preferences: dmPolicy ? { dmPolicy } : {},
    });

    // Contacts-DM follow-up (2026-07-26): an empty query is the picker's IDLE state — it lists the
    // caller's contacts so removing the Contacts dropdown doesn't remove the ability to find a contact.
    it('empty / whitespace query lists the caller contacts, flagged isContact', async () => {
      connections.connectedIds.mockResolvedValue(new Set(['friend']));
      prisma.account.findMany.mockResolvedValue([acc('friend', 'contacts', 'Léa B.')]);

      const res = await service.search('caller', '   ');

      expect(res.items).toEqual([
        { id: 'friend', name: 'Léa B.', avatarUrl: null, slug: 'slug-friend', isContact: true },
      ]);
      const where = prisma.account.findMany.mock.calls[0][0].where;
      expect(where.id).toEqual({ in: ['friend'] });
      expect(where.displayName).toBeUndefined();
    });

    it('empty query with no contacts → { items: [] } without a DB hit', async () => {
      await expect(service.search('caller', '   ')).resolves.toEqual({ items: [] });
      await expect(service.search('caller', undefined as unknown as string)).resolves.toEqual({ items: [] });
      expect(prisma.account.findMany).not.toHaveBeenCalled();
    });

    it('empty query drops a blocked contact', async () => {
      connections.connectedIds.mockResolvedValue(new Set(['friend', 'blk']));
      blocks.blockedPairIds.mockResolvedValue(new Set(['blk']));
      prisma.account.findMany.mockResolvedValue([acc('friend', 'contacts')]);

      await service.search('caller', '');

      expect(prisma.account.findMany.mock.calls[0][0].where.id).toEqual({ in: ['friend'] });
    });

    it('ranks contacts first and flags them for a non-empty query', async () => {
      prisma.account.findMany.mockResolvedValue([
        acc('anyone', 'anyone', 'Aaa'), // alphabetically first, but not a contact
        acc('friend', 'requests', 'Zzz'),
      ]);
      connections.connectedIds.mockResolvedValue(new Set(['friend']));

      const res = await service.search('caller', 'user');

      expect(res.items.map((i) => i.id)).toEqual(['friend', 'anyone']);
      expect(res.items.map((i) => i.isContact)).toEqual([true, false]);
    });

    it('queries case-insensitive displayName contains, trims + bounds q, excludes the caller', async () => {
      prisma.account.findMany.mockResolvedValue([acc('a', 'anyone')]);
      await service.search('caller', '  Yu' + 'x'.repeat(200) + '  ');
      const where = prisma.account.findMany.mock.calls[0][0].where;
      expect(where.id).toEqual({ not: 'caller' });
      expect(where.deletedAt).toBeNull();
      expect(where.displayName.mode).toBe('insensitive');
      expect((where.displayName.contains as string).length).toBeLessThanOrEqual(100);
      expect((where.displayName.contains as string).startsWith('Yu')).toBe(true);
    });

    it('includes reachable dmPolicy (anyone / requests / missing default) but excludes contacts-only non-contacts', async () => {
      prisma.account.findMany.mockResolvedValue([
        acc('anyone', 'anyone'),
        acc('requests', 'requests'),
        acc('missing'), // no dmPolicy key → defaults to requests → reachable
        acc('contacts', 'contacts'), // non-contact with contacts-only → excluded
      ]);
      const res = await service.search('caller', 'user');
      expect(res.items.map((i) => i.id).sort()).toEqual(['anyone', 'missing', 'requests']);
    });

    it('includes a contacts-only user WHEN they are a contact of the caller', async () => {
      prisma.account.findMany.mockResolvedValue([acc('friend', 'contacts')]);
      connections.connectedIds.mockResolvedValue(new Set(['friend']));
      const res = await service.search('caller', 'user');
      expect(res.items.map((i) => i.id)).toEqual(['friend']);
    });

    it('excludes a blocked pair in either direction', async () => {
      prisma.account.findMany.mockResolvedValue([acc('ok', 'anyone'), acc('blk', 'anyone')]);
      blocks.blockedPairIds.mockResolvedValue(new Set(['blk']));
      const res = await service.search('caller', 'user');
      expect(res.items.map((i) => i.id)).toEqual(['ok']);
    });

    it('caps the result at ACCOUNT_SEARCH_MAX and maps to ReachableUser', async () => {
      prisma.account.findMany.mockResolvedValue(
        Array.from({ length: ACCOUNT_SEARCH_MAX + 15 }, (_, i) => acc(`u${i}`, 'anyone')),
      );
      const res = await service.search('caller', 'user');
      expect(res.items.length).toBe(ACCOUNT_SEARCH_MAX);
      expect(res.items[0]).toEqual({ id: 'u0', name: 'User u0', avatarUrl: null, slug: 'slug-u0', isContact: false });
    });
  });
});
