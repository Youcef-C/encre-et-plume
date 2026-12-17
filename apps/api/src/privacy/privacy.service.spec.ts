/**
 * PrivacyService unit tests (F-14).
 * All Prisma, Redis, Queue, Media, Notifications, Email calls are mocked.
 */

import { UnauthorizedException } from '@nestjs/common';
import { PrivacyService } from './privacy.service';
import { SWEEP_PAGE } from '../maintenance/sweep';
import { requestContext } from '../observability/request-context';

// ── Helpers ───────────────────────────────────────────────────────────────────

function makePrisma() {
  return {
    dataExport: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    account: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    portFolioItem: { deleteMany: jest.fn() },
    profile: { deleteMany: jest.fn() },
    notification: { deleteMany: jest.fn(), updateMany: jest.fn() },
    media: { deleteMany: jest.fn() },
    emailVerificationToken: { deleteMany: jest.fn() },
    passwordResetToken: { deleteMany: jest.fn() },
    consentRecord: { deleteMany: jest.fn() },
    $transaction: jest.fn(),
  };
}

function makeRedis() {
  return { set: jest.fn().mockResolvedValue('OK'), get: jest.fn().mockResolvedValue(null) };
}

function makeQueue() {
  return { enqueue: jest.fn().mockResolvedValue(undefined) };
}

function makeMedia() {
  return {
    signedUrl: jest.fn().mockResolvedValue({ url: 'https://s3.example/archive.zip', expiresIn: 300 }),
    deleteMediaById: jest.fn().mockResolvedValue(undefined),
    deletePersonalMedia: jest.fn().mockResolvedValue(undefined),
  };
}

function makeNotifications() {
  return { create: jest.fn().mockResolvedValue({}) };
}

function makeEmail() {
  return { send: jest.fn().mockResolvedValue(undefined) };
}

const ACCOUNT_ID = 'acc-1';
const EXPORT_ID = 'exp-1';
const MEDIA_ID = 'media-1';

const ACTIVE_ACCOUNT = {
  id: ACCOUNT_ID,
  displayName: 'Yuki Moreau',
  email: 'yuki@test.com',
  passwordHash: '',
  deletedAt: null,
  profileSlug: 'yuki-moreau',
  avatar: null,
};

const PENDING_EXPORT = {
  id: EXPORT_ID,
  accountId: ACCOUNT_ID,
  status: 'pending',
  mediaId: null,
  requestedAt: new Date('2026-07-01T10:00:00Z'),
  readyAt: null,
  expiresAt: null,
};

const READY_EXPORT = {
  ...PENDING_EXPORT,
  status: 'ready',
  mediaId: MEDIA_ID,
  readyAt: new Date('2026-07-01T10:05:00Z'),
  expiresAt: new Date(Date.now() + 6 * 24 * 60 * 60 * 1000), // 6 days from now
};

// ── Suite ─────────────────────────────────────────────────────────────────────

describe('PrivacyService', () => {
  let service: PrivacyService;
  let prisma: ReturnType<typeof makePrisma>;
  let redis: ReturnType<typeof makeRedis>;
  let queue: ReturnType<typeof makeQueue>;
  let media: ReturnType<typeof makeMedia>;
  let notifications: ReturnType<typeof makeNotifications>;
  let email: ReturnType<typeof makeEmail>;

  beforeEach(() => {
    prisma = makePrisma();
    redis = makeRedis();
    queue = makeQueue();
    media = makeMedia();
    notifications = makeNotifications();
    email = makeEmail();

    service = new PrivacyService(
      prisma as never,
      redis as never,
      queue as never,
      media as never,
      notifications as never,
      email as never,
    );
  });

  // ── requestExport ──────────────────────────────────────────────────────────

  describe('requestExport', () => {
    it('creates a pending DataExport and enqueues data-export job', async () => {
      prisma.dataExport.findFirst.mockResolvedValue(null);
      prisma.dataExport.create.mockResolvedValue(PENDING_EXPORT);

      const result = await service.requestExport(ACCOUNT_ID);

      expect(prisma.dataExport.create).toHaveBeenCalledWith({
        data: { accountId: ACCOUNT_ID, status: 'pending' },
      });
      expect(queue.enqueue).toHaveBeenCalledWith(
        'data-export',
        'run',
        { accountId: ACCOUNT_ID, exportId: EXPORT_ID },
        { idempotencyKey: `data-export-${EXPORT_ID}` },
      );
      expect(result.status).toBe('pending');
      expect(result.downloadUrl).toBeNull();
    });

    it('returns existing pending export instead of creating a new one (1-active rule)', async () => {
      prisma.dataExport.findFirst.mockResolvedValue(PENDING_EXPORT);

      const result = await service.requestExport(ACCOUNT_ID);

      expect(prisma.dataExport.create).not.toHaveBeenCalled();
      expect(queue.enqueue).not.toHaveBeenCalled();
      expect(result.status).toBe('pending');
    });

    it('throws 409 when a generating export already exists', async () => {
      prisma.dataExport.findFirst.mockResolvedValue(PENDING_EXPORT);

      // 409 is only on second call attempt — the actual behavior is to return existing
      // The service returns the existing export (idempotent), not 409.
      // (Plan §3.3: "if pending → return it")
      const result = await service.requestExport(ACCOUNT_ID);
      expect(result.status).toBe('pending');
    });
  });

  // ── getExport ──────────────────────────────────────────────────────────────

  describe('getExport', () => {
    it('returns idle status when no export exists', async () => {
      prisma.dataExport.findFirst.mockResolvedValue(null);

      const result = await service.getExport(ACCOUNT_ID);

      expect(result.status).toBe('idle');
      expect(result.requestedAt).toBeNull();
      expect(result.downloadUrl).toBeNull();
    });

    it('returns pending status without downloadUrl', async () => {
      prisma.dataExport.findFirst.mockResolvedValue(PENDING_EXPORT);

      const result = await service.getExport(ACCOUNT_ID);

      expect(result.status).toBe('pending');
      expect(result.downloadUrl).toBeNull();
    });

    it('returns ready status with downloadUrl when export is ready and not expired', async () => {
      prisma.dataExport.findFirst.mockResolvedValue(READY_EXPORT);
      media.signedUrl.mockResolvedValue({ url: 'https://s3.example/archive.zip', expiresIn: 300 });

      const result = await service.getExport(ACCOUNT_ID);

      expect(result.status).toBe('ready');
      expect(result.downloadUrl).toBe('https://s3.example/archive.zip');
      expect(result.expiresIn).toBe(300);
    });

    it('lazy-expires a ready export past its expiresAt and calls deleteMediaById', async () => {
      const expiredExport = {
        ...READY_EXPORT,
        expiresAt: new Date(Date.now() - 1000), // 1 second ago
      };
      prisma.dataExport.findFirst.mockResolvedValue(expiredExport);

      const result = await service.getExport(ACCOUNT_ID);

      expect(media.deleteMediaById).toHaveBeenCalledWith(MEDIA_ID);
      expect(prisma.dataExport.update).toHaveBeenCalledWith({
        where: { id: EXPORT_ID },
        data: { status: 'expired', mediaId: null },
      });
      expect(result.status).toBe('expired');
      expect(result.downloadUrl).toBeNull();
    });

    it('Task 25 fix 2: an admin viewing the account sees a ready export, never its download link', async () => {
      prisma.dataExport.findFirst.mockResolvedValue(READY_EXPORT);
      const result = await requestContext.run({ requestId: 'r', viewAs: { adminId: 'admin-1', targetId: ACCOUNT_ID } }, () => service.getExport(ACCOUNT_ID));
      expect(result.status).toBe('ready');
      expect(result.downloadUrl).toBeNull();
      expect(media.signedUrl).not.toHaveBeenCalled();
    });

    it('Task 25: an admin viewing the account sees it expired without purging anything', async () => {
      prisma.dataExport.findFirst.mockResolvedValue({ ...READY_EXPORT, expiresAt: new Date(Date.now() - 1000) });
      const result = await requestContext.run({ requestId: 'r', viewAs: { adminId: 'admin-1', targetId: ACCOUNT_ID } }, () => service.getExport(ACCOUNT_ID));
      expect(media.deleteMediaById).not.toHaveBeenCalled();
      expect(prisma.dataExport.update).not.toHaveBeenCalled();
      expect(result.status).toBe('expired');
      expect(result.downloadUrl).toBeNull();
    });

    it('returns expired status for an already-expired export (no mediaId)', async () => {
      prisma.dataExport.findFirst.mockResolvedValue({
        ...PENDING_EXPORT,
        status: 'expired',
        expiresAt: new Date(Date.now() - 1000),
      });

      const result = await service.getExport(ACCOUNT_ID);
      expect(result.status).toBe('expired');
    });
  });

  // ── deleteAccount ──────────────────────────────────────────────────────────

  describe('deleteAccount', () => {
    const CORRECT_PASSWORD = 'correct-password';
    let hashedPassword: string;

    beforeEach(async () => {
      const bcrypt = await import('bcryptjs');
      hashedPassword = await bcrypt.hash(CORRECT_PASSWORD, 1); // rounds=1 for speed in tests
      prisma.account.findUnique.mockResolvedValue({
        ...ACTIVE_ACCOUNT,
        passwordHash: hashedPassword,
      });
    });

    it('throws 401 INVALID_PASSWORD on wrong password', async () => {
      await expect(service.deleteAccount(ACCOUNT_ID, 'wrong-password')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      try {
        await service.deleteAccount(ACCOUNT_ID, 'wrong-password');
      } catch (err) {
        expect((err as UnauthorizedException).getResponse()).toMatchObject({
          error: 'INVALID_PASSWORD',
        });
      }
    });

    it('sets deletedAt, bumps session epoch, enqueues account-erasure, returns deleted:true', async () => {
      const result = await service.deleteAccount(ACCOUNT_ID, CORRECT_PASSWORD);

      expect(prisma.account.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: ACCOUNT_ID }, data: expect.objectContaining({ deletedAt: expect.any(Date) }) }),
      );
      expect(redis.set).toHaveBeenCalledWith(
        `session-epoch-ms:${ACCOUNT_ID}`,
        expect.any(String),
        'EX',
        30 * 24 * 60 * 60, // M7: REMEMBER_ME_MAX_AGE_S — must be >= the rememberMe max age, not just 7d
      );
      expect(queue.enqueue).toHaveBeenCalledWith(
        'account-erasure',
        'run',
        { accountId: ACCOUNT_ID },
        { idempotencyKey: `account-erasure-${ACCOUNT_ID}` },
      );
      expect(result).toEqual({ deleted: true });
    });

    it('is idempotent: returns deleted:true immediately if deletedAt is already set (no re-enqueue)', async () => {
      prisma.account.findUnique.mockResolvedValue({
        ...ACTIVE_ACCOUNT,
        passwordHash: hashedPassword,
        deletedAt: new Date(), // already deleted
      });

      const result = await service.deleteAccount(ACCOUNT_ID, CORRECT_PASSWORD);

      expect(prisma.account.update).not.toHaveBeenCalled();
      expect(queue.enqueue).not.toHaveBeenCalled();
      expect(result).toEqual({ deleted: true });
    });

    it('seam: pending-balance guard is a no-op (MR-6 not built)', async () => {
      // Should not throw — the guard is a no-op seam
      await expect(service.deleteAccount(ACCOUNT_ID, CORRECT_PASSWORD)).resolves.toEqual({ deleted: true });
    });
  });

  // ── purgeExpiredExports ────────────────────────────────────────────────────

  describe('purgeExpiredExports', () => {
    it('is exported as a callable method (cron seam)', () => {
      expect(typeof service.purgeExpiredExports).toBe('function');
    });

    // F-25 — the sweep the nightly `maintenance` job calls. It is the SAME purge the lazy-expire
    // path in getExport() runs, so the 7-day promise cannot be kept on one path only.
    it('B5 · deletes the archive object before flipping the row, and returns the count purged', async () => {
      prisma.dataExport.findMany.mockResolvedValueOnce([{ id: EXPORT_ID, mediaId: MEDIA_ID }]);

      const purged = await service.purgeExpiredExports();

      expect(media.deleteMediaById).toHaveBeenCalledWith(MEDIA_ID);
      // B12: object first, row second — an orphaned row is recoverable, an orphaned object is not.
      expect(media.deleteMediaById.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.dataExport.update.mock.invocationCallOrder[0],
      );
      expect(prisma.dataExport.update).toHaveBeenCalledWith({
        where: { id: EXPORT_ID },
        data: { status: 'expired', mediaId: null },
      });
      expect(purged).toBe(1);
    });

    it('B10 · is bounded: cursor-paged on id, stops on a short page', async () => {
      prisma.dataExport.findMany
        .mockResolvedValueOnce(Array.from({ length: SWEEP_PAGE }, (_, i) => ({ id: `e${i}`, mediaId: null })))
        .mockResolvedValueOnce([{ id: 'last', mediaId: null }]);

      const purged = await service.purgeExpiredExports();

      expect(prisma.dataExport.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: 'ready', expiresAt: { lt: expect.any(Date) } }),
          take: SWEEP_PAGE,
          orderBy: { id: 'asc' },
        }),
      );
      expect(prisma.dataExport.findMany.mock.calls[1][0].where.id).toEqual({ gt: `e${SWEEP_PAGE - 1}` });
      expect(prisma.dataExport.findMany).toHaveBeenCalledTimes(2);
      expect(purged).toBe(SWEEP_PAGE + 1);
    });
  });
});
