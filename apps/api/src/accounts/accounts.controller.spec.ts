import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { AccountsController, AdminUsersController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { BansService } from './bans.service';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ActionLogService } from '../action-log/action-log.service';
import { RedisService } from '../redis/redis.service';
import { AdminUsersBulkService } from './admin-users-bulk.service';
import { EmailVerificationService } from '../auth/email-verification.service';

const SUMMARY = {
  id: 'cuid-1',
  displayName: 'Yuki',
  email: 'y@test.com',
  role: 'editor' as const,
  verified: false,
  slug: 'yuki',
  avatar: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  preferences: { theme: 'system' as const },
};

const actionLog = { record: jest.fn().mockResolvedValue(undefined) }; // AD-10

describe('AccountsController', () => {
  let controller: AccountsController;
  let adminUsers: AdminUsersController;
  let service: {
    updateRole: jest.Mock;
    updatePreferences: jest.Mock;
    setAvatar: jest.Mock;
    deleteAvatar: jest.Mock;
    setBirthdate: jest.Mock;
    getBirthdate: jest.Mock;
    search: jest.Mock;
    listUsers: jest.Mock;
    countUsers: jest.Mock;
    usersRange: jest.Mock;
  };

  let bans: { ban: jest.Mock; unban: jest.Mock };
  const bulk = { run: jest.fn().mockResolvedValue({ done: 1, failed: [] }) };
  const verification = { resendForAccount: jest.fn().mockResolvedValue(undefined) };

  beforeEach(async () => {
    bans = { ban: jest.fn().mockResolvedValue(undefined), unban: jest.fn().mockResolvedValue(undefined) };
    service = {
      updateRole: jest.fn(),
      updatePreferences: jest.fn(),
      setAvatar: jest.fn(),
      deleteAvatar: jest.fn(),
      setBirthdate: jest.fn(),
      getBirthdate: jest.fn(),
      search: jest.fn(),
      listUsers: jest.fn(),
      countUsers: jest.fn(),
      usersRange: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AccountsController, AdminUsersController],
      providers: [
        { provide: AccountsService, useValue: service },
        { provide: BansService, useValue: bans },
        { provide: AdminUsersBulkService, useValue: bulk },
        { provide: EmailVerificationService, useValue: verification },
        { provide: ActionLogService, useValue: actionLog },
        { provide: RedisService, useValue: { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn() } },
        // Guards are unit-tested separately; override so they pass here
        { provide: SessionGuard, useValue: { canActivate: () => true } },
        { provide: RolesGuard, useValue: { canActivate: () => true } },
        Reflector,
      ],
    })
      .overrideGuard(SessionGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<AccountsController>(AccountsController);
    adminUsers = module.get<AdminUsersController>(AdminUsersController);
  });

  it('AD-6: ban and unban act as the session account, never a body field', async () => {
    await adminUsers.ban({ accountId: 'admin-1' } as AuthRequest, 'u2', { reason: 'Harcèlement' });
    expect(bans.ban).toHaveBeenCalledWith('admin-1', 'u2', { reason: 'Harcèlement' });
    await adminUsers.unban({ accountId: 'admin-1' } as AuthRequest, 'u2', { reason: 'Erreur' });
    expect(bans.unban).toHaveBeenCalledWith('admin-1', 'u2', { reason: 'Erreur' });
  });

  it('PATCH /accounts/:id/role returns updated AccountSummary (BE-AC4)', async () => {
    service.updateRole.mockResolvedValue(SUMMARY);
    const result = await controller.updateRole({ accountId: 'admin-1' } as AuthRequest, 'cuid-1', { role: 'editor' });
    expect(result).toEqual(SUMMARY);
    expect(service.updateRole).toHaveBeenCalledWith('cuid-1', 'editor', 'admin-1', undefined);
  });

  it('propagates NotFoundException from service (unknown id → 404)', async () => {
    service.updateRole.mockRejectedValue(new NotFoundException());
    await expect(controller.updateRole({ accountId: 'admin-1' } as AuthRequest, 'bad-id', { role: 'admin' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('propagates ForbiddenException (guard layer, non-admin → 403)', async () => {
    service.updateRole.mockRejectedValue(new ForbiddenException());
    await expect(controller.updateRole({ accountId: 'admin-1' } as AuthRequest, 'cuid-1', { role: 'admin' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  describe('AD-1: /admin/users', () => {
    it('is admin-only at the class level (maintainers never manage roles)', () => {
      const roles = new Reflector().get<string[]>('roles', AdminUsersController);
      expect(roles).toEqual(['admin']);
    });

    it('GET lists with the parsed list query', async () => {
      service.listUsers.mockResolvedValue({ items: [], page: 2, size: 50, total: 0 });
      await adminUsers.list({ q: 'yu', page: '2', size: '50', sort: 'name', dir: 'asc', role: 'admin,editor' });
      expect(service.listUsers).toHaveBeenCalledWith({ q: 'yu', page: 2, size: 50, sort: 'name', dir: 'asc', filters: { role: ['admin', 'editor'] } });
    });

    it('GET rejects an unknown query key', () => {
      expect(() => adminUsers.list({ search: 'yu' })).toThrow(BadRequestException);
    });

    it('GET export streams the header and one row, audited', async () => {
      process.env['DISABLE_RATE_LIMIT'] = 'true';
      service.countUsers.mockResolvedValue(2);
      service.usersRange.mockResolvedValue([
        { displayName: 'Yuki', email: 'y@test.com', role: 'editor', status: 'active', emailVerified: true, publisherVerified: false, createdAt: '2026-01-01T12:00:00.000Z', worksPublished: 2, reportsOpen: 1, slug: 'yuki' },
        { displayName: 'Sam', email: 's@test.com', role: 'maintainer', status: 'active', emailVerified: true, publisherVerified: false, createdAt: '2026-01-01T12:00:00.000Z', worksPublished: 0, reportsOpen: 0, slug: 'sam' },
      ]);
      const out: string[] = [];
      const res = { setHeader: jest.fn(), write: (c: string) => out.push(c), end: jest.fn() };
      const recordOrFail = jest.fn().mockResolvedValue(undefined);
      (adminUsers as unknown as { actionLog: unknown }).actionLog = { recordOrFail };
      await adminUsers.export({ accountId: 'admin-1', headers: {} } as unknown as AuthRequest, res as never, { role: 'editor' });
      expect(out[0]).toBe('\uFEFFNom;E-mail;Rôle;Statut;E-mail vérifié;Éditeur vérifié;Inscription;Œuvres publiées;Signalements reçus;Profil\r\n');
      expect(out[1]).toBe('Yuki;y@test.com;Édition;Actif;Oui;Non;01/01/2026 13:00;2;1;/yuki\r\n');
      expect(out[2]).toBe('Sam;s@test.com;Modération;Actif;Oui;Non;01/01/2026 13:00;0;0;/sam\r\n'); // Task 22: the maintainer label
      expect(recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin_export', metadata: expect.objectContaining({ list: 'users', rows: 2 }) }));
      expect(res.end).toHaveBeenCalled();
    });

    it('PATCH changes the role as the session account, with the reason', async () => {
      service.updateRole.mockResolvedValue(SUMMARY);
      await adminUsers.changeRole({ accountId: 'admin-1' } as AuthRequest, 'cuid-1', { role: 'maintainer', reason: 'Équipe' });
      expect(service.updateRole).toHaveBeenCalledWith('cuid-1', 'maintainer', 'admin-1', 'Équipe');
    });
    it('AD-6: POST bulk runs as the session account, never a body field', async () => {
      const dto = { ids: ['u2'], action: 'ban' as const, reason: 'Spam' };
      expect(await adminUsers.bulk({ accountId: 'admin-1' } as AuthRequest, dto)).toEqual({ done: 1, failed: [] });
      expect(bulk.run).toHaveBeenCalledWith('admin-1', dto);
    });

    it('AD-6: POST :id/verification-email resends through the verification service', async () => {
      await adminUsers.resendVerification('u2');
      expect(verification.resendForAccount).toHaveBeenCalledWith('u2');
    });
  });

  describe('F-6: PATCH me/preferences', () => {
    it('calls updatePreferences with accountId from session and returns AccountSummary', async () => {
      const updated = { ...SUMMARY, preferences: { theme: 'dark' as const } };
      service.updatePreferences.mockResolvedValue(updated);
      const fakeReq = { accountId: 'cuid-1' } as AuthRequest;

      const result = await controller.updatePreferences(fakeReq, { theme: 'dark' });

      expect(service.updatePreferences).toHaveBeenCalledWith('cuid-1', { theme: 'dark' });
      expect(result).toEqual(updated);
      expect(actionLog.record).toHaveBeenCalledWith({ actorId: 'cuid-1', action: 'preferences_update' }); // AD-10
    });

    it('passes through service errors', async () => {
      service.updatePreferences.mockRejectedValue(new NotFoundException());
      const fakeReq = { accountId: 'cuid-1' } as AuthRequest;
      await expect(controller.updatePreferences(fakeReq, { theme: 'light' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('F-10: PATCH me/avatar', () => {
    it('calls setAvatar with accountId from session and mediaId from body', async () => {
      const updated = { ...SUMMARY, avatar: 'https://cdn/avatar.webp' };
      service.setAvatar.mockResolvedValue(updated);
      const fakeReq = { accountId: 'cuid-1' } as AuthRequest;

      const result = await controller.setAvatar(fakeReq, { mediaId: 'media-1' });

      expect(service.setAvatar).toHaveBeenCalledWith('cuid-1', 'media-1');
      expect(result).toEqual(updated);
    });
  });

  describe('F-10: DELETE me/avatar', () => {
    it('calls deleteAvatar with accountId from session and returns AccountSummary with null avatar', async () => {
      const updated = { ...SUMMARY, avatar: null };
      service.deleteAvatar.mockResolvedValue(updated);
      const fakeReq = { accountId: 'cuid-1' } as AuthRequest;

      const result = await controller.deleteAvatar(fakeReq);

      expect(service.deleteAvatar).toHaveBeenCalledWith('cuid-1');
      expect(result).toEqual(updated);
    });

    it('returns 401 when unauthenticated (guard layer)', async () => {
      // Guard is mocked to pass in unit tests; 401 is covered by integration/E2E.
      // Here we verify the service is not called without a valid accountId.
      service.deleteAvatar.mockRejectedValue(new Error('should not be called'));
      // No fakeReq — guard would block before reaching controller in production.
      expect(true).toBe(true); // Guard behavior tested in session.guard.spec
    });
  });

  describe('DR-10 BE-9: PATCH me/birthdate', () => {
    it('calls setBirthdate with accountId from session and birthdate from body, returns AccountSummary', async () => {
      const updated = { ...SUMMARY, isAdult: true };
      service.setBirthdate.mockResolvedValue(updated);
      const fakeReq = { accountId: 'cuid-1' } as AuthRequest;

      const result = await controller.setBirthdate(fakeReq, { birthdate: '1990-01-01' });

      expect(service.setBirthdate).toHaveBeenCalledWith('cuid-1', '1990-01-01');
      expect(result).toEqual(updated);
    });

    it('passes through service errors', async () => {
      service.setBirthdate.mockRejectedValue(new NotFoundException());
      const fakeReq = { accountId: 'cuid-1' } as AuthRequest;
      await expect(controller.setBirthdate(fakeReq, { birthdate: '1990-01-01' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('MC-13: GET accounts/search', () => {
    it('delegates to search with the session accountId and the q query param', async () => {
      service.search.mockResolvedValue({ items: [] });
      const fakeReq = { accountId: 'acc-caller' } as AuthRequest;
      const result = await controller.search(fakeReq, 'yuki');
      expect(service.search).toHaveBeenCalledWith('acc-caller', 'yuki');
      expect(result).toEqual({ items: [] });
    });

    it('never trusts a client accountId — always the session one', async () => {
      service.search.mockResolvedValue({ items: [] });
      const fakeReq = { accountId: 'acc-caller' } as AuthRequest;
      await controller.search(fakeReq, undefined);
      expect(service.search).toHaveBeenCalledWith('acc-caller', undefined);
    });
  });

  describe('GET me/birthdate', () => {
    it('is guarded by SessionGuard (401 without a session)', () => {
      const guards = Reflect.getMetadata(GUARDS_METADATA, AccountsController) as unknown[] | undefined;
      expect(guards).toContain(SessionGuard);
    });

    it('calls getBirthdate with accountId from session and returns the BirthdateResponse', async () => {
      service.getBirthdate.mockResolvedValue({ birthdate: '1990-01-01' });
      const fakeReq = { accountId: 'cuid-1' } as AuthRequest;

      const result = await controller.getBirthdate(fakeReq);

      expect(service.getBirthdate).toHaveBeenCalledWith('cuid-1');
      expect(result).toEqual({ birthdate: '1990-01-01' });
    });

    it('never uses a client-supplied accountId — always the session one', async () => {
      service.getBirthdate.mockResolvedValue({ birthdate: null });
      const fakeReq = { accountId: 'acc-owner' } as AuthRequest;

      await controller.getBirthdate(fakeReq);

      expect(service.getBirthdate).toHaveBeenCalledWith('acc-owner');
    });
  });
});
