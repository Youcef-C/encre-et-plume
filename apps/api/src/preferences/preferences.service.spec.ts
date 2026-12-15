/**
 * NotificationPreferencesService unit tests (F-15).
 * All Prisma calls are mocked.
 */

import { BadRequestException } from '@nestjs/common';
import {
  NOTIFICATION_TYPES,
  PREFERENCE_MANDATORY,
  UNSUBSCRIBE_TOKEN_INVALID,
} from '@encre-et-plume/shared';
import { NotificationPreferencesService, unsubscribeKeyFor } from './preferences.service';

// ── Prisma mock ───────────────────────────────────────────────────────────────

function makePrisma() {
  return {
    notificationPreference: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      upsert: jest.fn(),
      deleteMany: jest.fn(),
    },
    account: {
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
}

const ACCOUNT_ID = 'acc-test-1';

// ── Suite ─────────────────────────────────────────────────────────────────────

describe('NotificationPreferencesService', () => {
  let service: NotificationPreferencesService;
  let prisma: ReturnType<typeof makePrisma>;

  beforeEach(() => {
    prisma = makePrisma();
    service = new NotificationPreferencesService(prisma as never);
  });

  // ── getMatrix ─────────────────────────────────────────────────────────────

  describe('getMatrix()', () => {
    it('returns defaults for all categories when no rows stored (BE-1, BE-2)', async () => {
      prisma.notificationPreference.findMany.mockResolvedValue([]);

      const { preferences } = await service.getMatrix(ACCOUNT_ID);

      expect(preferences).toHaveLength(NOTIFICATION_TYPES.length);
      for (const row of preferences) {
        const meta = NOTIFICATION_TYPES.find((m) => m.type === row.type)!;
        expect(row.inApp).toBe(meta.defaultInApp);
        expect(row.email).toBe(meta.defaultEmail);
        expect(row.mandatory).toBe(meta.mandatory);
        expect(row.group).toBe(meta.group);
      }
    });

    it('merges stored overrides over defaults', async () => {
      prisma.notificationPreference.findMany.mockResolvedValue([
        { accountId: ACCOUNT_ID, type: 'messages', channel: 'email', enabled: false },
        { accountId: ACCOUNT_ID, type: 'reactions', channel: 'in_app', enabled: false },
      ]);

      const { preferences } = await service.getMatrix(ACCOUNT_ID);

      const messages = preferences.find((r) => r.type === 'messages')!;
      expect(messages.email).toBe(false);
      expect(messages.inApp).toBe(true); // default, not overridden

      const reactions = preferences.find((r) => r.type === 'reactions')!;
      expect(reactions.inApp).toBe(false);
      expect(reactions.email).toBe(true); // default
    });

    it('returns rows in NOTIFICATION_TYPES order', async () => {
      prisma.notificationPreference.findMany.mockResolvedValue([]);

      const { preferences } = await service.getMatrix(ACCOUNT_ID);

      const types = preferences.map((r) => r.type);
      expect(types).toEqual(NOTIFICATION_TYPES.map((m) => m.type));
    });
  });

  // ── applyChanges ──────────────────────────────────────────────────────────

  describe('applyChanges()', () => {
    beforeEach(() => {
      prisma.notificationPreference.upsert.mockResolvedValue({});
      prisma.notificationPreference.findMany.mockResolvedValue([]);
    });

    it('upserts provided changes and returns updated matrix (BE-3)', async () => {
      const changes = [{ type: 'messages' as const, channel: 'email' as const, enabled: false }];

      await service.applyChanges(ACCOUNT_ID, changes);

      expect(prisma.notificationPreference.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { accountId_type_channel: { accountId: ACCOUNT_ID, type: 'messages', channel: 'email' } },
          create: { accountId: ACCOUNT_ID, type: 'messages', channel: 'email', enabled: false },
          update: { enabled: false },
        }),
      );
    });

    it('applying same change twice is idempotent (upsert semantics)', async () => {
      const changes = [{ type: 'reactions' as const, channel: 'in_app' as const, enabled: false }];

      await service.applyChanges(ACCOUNT_ID, changes);
      await service.applyChanges(ACCOUNT_ID, changes);

      expect(prisma.notificationPreference.upsert).toHaveBeenCalledTimes(2);
      // Both calls use the same where clause → upsert handles idempotency
    });

    it('throws 400 PREFERENCE_MANDATORY when trying to disable a mandatory category (BE-7)', async () => {
      const changes = [{ type: 'account' as const, channel: 'email' as const, enabled: false }];

      await expect(service.applyChanges(ACCOUNT_ID, changes)).rejects.toBeInstanceOf(
        BadRequestException,
      );

      try {
        await service.applyChanges(ACCOUNT_ID, changes);
      } catch (err) {
        expect((err as BadRequestException).getResponse()).toMatchObject({
          error: PREFERENCE_MANDATORY,
        });
      }
    });

    it('throws 400 PREFERENCE_MANDATORY for moderation mandatory category', async () => {
      const changes = [{ type: 'moderation' as const, channel: 'in_app' as const, enabled: false }];
      await expect(service.applyChanges(ACCOUNT_ID, changes)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('returns the full updated matrix after changes', async () => {
      prisma.notificationPreference.findMany.mockResolvedValue([
        { accountId: ACCOUNT_ID, type: 'messages', channel: 'email', enabled: false },
      ]);
      const changes = [{ type: 'messages' as const, channel: 'email' as const, enabled: false }];

      const { preferences } = await service.applyChanges(ACCOUNT_ID, changes);

      const messages = preferences.find((r) => r.type === 'messages')!;
      expect(messages.email).toBe(false);
    });
  });

  // ── isInAppAllowed ────────────────────────────────────────────────────────

  describe('isInAppAllowed()', () => {
    it('returns false when non-mandatory mapped type is disabled (BE-6)', async () => {
      prisma.notificationPreference.findUnique.mockResolvedValue({
        accountId: ACCOUNT_ID, type: 'reactions', channel: 'in_app', enabled: false,
      });

      const allowed = await service.isInAppAllowed(ACCOUNT_ID, 'like');
      expect(allowed).toBe(false);
    });

    it('returns true when non-mandatory mapped type is enabled (or default)', async () => {
      prisma.notificationPreference.findUnique.mockResolvedValue(null); // no row → default

      const allowed = await service.isInAppAllowed(ACCOUNT_ID, 'message');
      expect(allowed).toBe(true);
    });

    it('always returns true for mandatory mapped types (BE-7)', async () => {
      // 'system' maps to 'account' which is mandatory
      const allowed = await service.isInAppAllowed(ACCOUNT_ID, 'system');
      expect(allowed).toBe(true);
      // Should not query Prisma for mandatory types
      expect(prisma.notificationPreference.findUnique).not.toHaveBeenCalled();
    });

    it('F-16: the types that now have an e-mail follow the same category in the app', async () => {
      prisma.notificationPreference.findUnique.mockResolvedValue({ enabled: false });
      for (const [type, pref] of [['release', 'releases'], ['invitation', 'applications'], ['application_accepted', 'applications'], ['application_rejected', 'applications'], ['support', 'reactions'], ['donation', 'reactions']] as const) {
        await expect(service.isInAppAllowed(ACCOUNT_ID, type)).resolves.toBe(false);
        expect(prisma.notificationPreference.findUnique).toHaveBeenLastCalledWith({ where: { accountId_type_channel: { accountId: ACCOUNT_ID, type: pref, channel: 'in_app' } } });
      }
    });

    it('returns true for unmapped NotifTypes (no toggle exists)', async () => {
      // 'comment' has no mapping in NOTIF_TYPE_TO_PREF
      const allowed = await service.isInAppAllowed(ACCOUNT_ID, 'comment');
      expect(allowed).toBe(true);
      expect(prisma.notificationPreference.findUnique).not.toHaveBeenCalled();
    });

    it('always returns true for mandatory report type (moderation category)', async () => {
      // 'report' maps to 'moderation' which is mandatory
      const allowed = await service.isInAppAllowed(ACCOUNT_ID, 'report');
      expect(allowed).toBe(true);
    });
  });

  // ── recipient (F-16: the account an e-mail goes to, checked at enqueue AND at dispatch) ─

  describe('recipient()', () => {
    const live = { email: 'aya@test.com', deletedAt: null, bannedAt: null, unsubscribeKey: 'k'.repeat(43) };

    it('a mandatory e-mail: the CURRENT address of a live account, no preference read, no token', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...live, bannedAt: new Date() });
      await expect(service.recipient(ACCOUNT_ID)).resolves.toEqual({ accountId: ACCOUNT_ID, email: 'aya@test.com' });
      expect(prisma.notificationPreference.findUnique).not.toHaveBeenCalled();
    });

    it('an erased or unknown account gets nothing', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...live, deletedAt: new Date() });
      await expect(service.recipient(ACCOUNT_ID, 'messages')).resolves.toBeNull();
      prisma.account.findUnique.mockResolvedValue(null);
      await expect(service.recipient(ACCOUNT_ID)).resolves.toBeNull();
    });

    it('an opt-out e-mail: allowed by default, with the category token (opaque key + category, never the id)', async () => {
      prisma.account.findUnique.mockResolvedValue(live);
      prisma.notificationPreference.findUnique.mockResolvedValue(null);
      const r = await service.recipient(ACCOUNT_ID, 'applications');
      expect(r).toEqual({ accountId: ACCOUNT_ID, email: 'aya@test.com', unsubscribeToken: `${'k'.repeat(43)}.applications` });
      expect(r!.unsubscribeToken).not.toContain(ACCOUNT_ID);
      expect(r!.unsubscribeToken).not.toContain(Buffer.from(ACCOUNT_ID).toString('base64url'));
      expect(prisma.notificationPreference.findUnique).toHaveBeenCalledWith({
        where: { accountId_type_channel: { accountId: ACCOUNT_ID, type: 'applications', channel: 'email' } },
      });
    });

    it('an opt-out e-mail: null when the person turned the category off, or is banned', async () => {
      prisma.account.findUnique.mockResolvedValue(live);
      prisma.notificationPreference.findUnique.mockResolvedValue({ enabled: false });
      await expect(service.recipient(ACCOUNT_ID, 'reactions')).resolves.toBeNull();
      prisma.account.findUnique.mockResolvedValue({ ...live, bannedAt: new Date() });
      await expect(service.recipient(ACCOUNT_ID, 'messages')).resolves.toBeNull();
    });

    it('the first opt-out e-mail stores the account key (a keyed hash of the id, set once: guarded on null)', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...live, unsubscribeKey: null });
      prisma.notificationPreference.findUnique.mockResolvedValue(null);
      const r = await service.recipient(ACCOUNT_ID, 'messages');
      const key = unsubscribeKeyFor(ACCOUNT_ID);
      expect(prisma.account.updateMany).toHaveBeenCalledWith({ where: { id: ACCOUNT_ID, unsubscribeKey: null }, data: { unsubscribeKey: key } });
      expect(r!.unsubscribeToken).toBe(`${key}.messages`);
      expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(unsubscribeKeyFor('other-account')).not.toBe(key);
    });
  });

  // ── buildUnsubscribeToken / unsubscribe ───────────────────────────────────

  describe('devUnsubscribeToken() (the non-production e2e seam)', () => {
    it('the token of a live address for an opt-out category; null for an unknown address or a mandatory category', async () => {
      prisma.account.findUnique.mockResolvedValue({ id: ACCOUNT_ID, deletedAt: null, unsubscribeKey: null });
      await expect(service.devUnsubscribeToken('aya@test.com', 'releases')).resolves.toBe(`${unsubscribeKeyFor(ACCOUNT_ID)}.releases`);
      expect(prisma.account.findUnique).toHaveBeenCalledWith({ where: { email: 'aya@test.com' }, select: { id: true, deletedAt: true, unsubscribeKey: true } });
      await expect(service.devUnsubscribeToken('aya@test.com', 'account')).resolves.toBeNull();
      prisma.account.findUnique.mockResolvedValue(null);
      await expect(service.devUnsubscribeToken('x@test.com', 'messages')).resolves.toBeNull();
    });
  });

  describe('unsubscribe() with the opaque token', () => {
    const KEY = unsubscribeKeyFor(ACCOUNT_ID);
    beforeEach(() => {
      prisma.notificationPreference.upsert.mockResolvedValue({});
      prisma.account.findUnique.mockResolvedValue({ id: ACCOUNT_ID });
    });
    const invalid = async (token: string) => {
      await expect(service.unsubscribe(token)).rejects.toBeInstanceOf(BadRequestException);
      await service.unsubscribe(token).catch((err: BadRequestException) => expect(err.getResponse()).toMatchObject({ error: UNSUBSCRIBE_TOKEN_INVALID }));
    };

    it('looks the account up by its key and turns that category off by e-mail (BE-4)', async () => {
      const result = await service.unsubscribe(`${KEY}.messages`);
      expect(prisma.account.findUnique).toHaveBeenCalledWith({ where: { unsubscribeKey: KEY }, select: { id: true } });
      expect(result).toEqual({ unsubscribed: true, group: 'Messages' });
      expect(prisma.notificationPreference.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { accountId_type_channel: { accountId: ACCOUNT_ID, type: 'messages', channel: 'email' } },
          create: expect.objectContaining({ enabled: false }),
          update: { enabled: false },
        }),
      );
    });

    it('the new categories too (Nouveaux chapitres, the weekly digest)', async () => {
      expect((await service.unsubscribe(`${KEY}.releases`)).group).toBe('Nouveaux chapitres');
      expect((await service.unsubscribe(`${KEY}.digest`)).group).toBe("Résumé d'activité hebdomadaire");
    });

    it('an unknown key (tampered, or revoked) is UNSUBSCRIBE_TOKEN_INVALID, nothing written', async () => {
      prisma.account.findUnique.mockResolvedValue(null);
      await invalid(`${KEY}x.messages`);
      expect(prisma.notificationPreference.upsert).not.toHaveBeenCalled();
    });

    it('a malformed token, an old id-carrying token, a mandatory or unknown category: invalid, no lookup', async () => {
      await invalid('not-a-valid-token');
      await invalid(`${Buffer.from(ACCOUNT_ID).toString('base64url')}.messages.1999999999.sig`);
      await invalid(`${KEY}.account`);
      await invalid(`${KEY}.moderation`);
      await invalid(`${KEY}.nope`);
      await invalid('');
      expect(prisma.account.findUnique).not.toHaveBeenCalled();
    });
  });
});
