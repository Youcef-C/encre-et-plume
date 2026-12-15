/**
 * NotificationPreferencesController + UnsubscribeController unit tests (F-15).
 */

import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';
import { NOTIFICATION_TYPES, UNSUBSCRIBE_TOKEN_INVALID } from '@encre-et-plume/shared';
import { NotificationPreferencesController } from './preferences.controller';
import { UnsubscribeController } from './preferences.controller';
import { NotificationPreferencesService } from './preferences.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { ActionLogService } from '../action-log/action-log.service';

const ACCOUNT_ID = 'acc-ctrl-1';

function makeReq(overrides: Partial<{ accountId: string }> = {}) {
  return { accountId: ACCOUNT_ID, ...overrides };
}

function makeFullMatrix() {
  return {
    preferences: NOTIFICATION_TYPES.map((m) => ({
      type: m.type,
      group: m.group,
      mandatory: m.mandatory,
      inApp: m.defaultInApp,
      email: m.defaultEmail,
    })),
  };
}

const actionLog = { record: jest.fn().mockResolvedValue(undefined) }; // AD-10

describe('NotificationPreferencesController', () => {
  let controller: NotificationPreferencesController;
  let service: jest.Mocked<Pick<NotificationPreferencesService, 'getMatrix' | 'applyChanges'>>;

  beforeEach(async () => {
    service = {
      getMatrix: jest.fn().mockResolvedValue(makeFullMatrix()),
      applyChanges: jest.fn().mockResolvedValue(makeFullMatrix()),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [NotificationPreferencesController],
      providers: [
        { provide: NotificationPreferencesService, useValue: service },
        { provide: SessionGuard, useValue: { canActivate: () => true } },
        { provide: ActionLogService, useValue: actionLog },
      ],
    })
      .overrideGuard(SessionGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<NotificationPreferencesController>(NotificationPreferencesController);
    actionLog.record.mockClear();
  });

  describe('GET /me/notification-preferences', () => {
    it('delegates to service.getMatrix with accountId and returns full matrix (BE-2)', async () => {
      const result = await controller.getPreferences(makeReq() as never);

      expect(service.getMatrix).toHaveBeenCalledWith(ACCOUNT_ID);
      expect(result.preferences).toHaveLength(NOTIFICATION_TYPES.length);
    });
  });

  describe('PATCH /me/notification-preferences', () => {
    it('delegates to service.applyChanges with accountId and changes (BE-3)', async () => {
      const dto = { changes: [{ type: 'messages' as const, channel: 'email' as const, enabled: false }] };

      const result = await controller.updatePreferences(makeReq() as never, dto as never);

      expect(service.applyChanges).toHaveBeenCalledWith(ACCOUNT_ID, dto.changes);
      expect(actionLog.record).toHaveBeenCalledWith({ actorId: ACCOUNT_ID, action: 'preferences_update' }); // AD-10
      expect(result.preferences).toHaveLength(NOTIFICATION_TYPES.length);
    });

    it('propagates BadRequestException from service on mandatory category (BE-7)', async () => {
      service.applyChanges.mockRejectedValue(
        new BadRequestException({ error: UNSUBSCRIBE_TOKEN_INVALID }),
      );

      await expect(
        controller.updatePreferences(makeReq() as never, { changes: [] } as never),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});

describe('UnsubscribeController', () => {
  let controller: UnsubscribeController;
  let service: jest.Mocked<Pick<NotificationPreferencesService, 'unsubscribe' | 'devUnsubscribeToken'>>;
  let redis: { incr: jest.Mock; expire: jest.Mock };
  const req = { ip: '203.0.113.9' } as never;

  beforeEach(async () => {
    service = {
      unsubscribe: jest.fn().mockResolvedValue({ unsubscribed: true as const, group: 'Messages' }),
      devUnsubscribeToken: jest.fn().mockResolvedValue('key.messages'),
    };
    redis = { incr: jest.fn().mockResolvedValue(1), expire: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [UnsubscribeController],
      providers: [
        { provide: NotificationPreferencesService, useValue: service },
        { provide: RedisService, useValue: redis },
      ],
    }).compile();

    controller = module.get<UnsubscribeController>(UnsubscribeController);
  });

  describe('POST /unsubscribe', () => {
    it('delegates to service.unsubscribe and returns response (BE-4)', async () => {
      const result = await controller.unsubscribe({ token: 'valid-token' } as never, req);
      expect(service.unsubscribe).toHaveBeenCalledWith('valid-token');
      expect(result).toEqual({ unsubscribed: true, group: 'Messages' });
    });

    it('is public — no guard applied', () => {
      // If a guard were required, the DI container would fail without JwtService injection.
      expect(controller).toBeDefined();
    });

    it('propagates BadRequestException for invalid token (BE-4)', async () => {
      service.unsubscribe.mockRejectedValue(new BadRequestException({ error: UNSUBSCRIBE_TOKEN_INVALID }));
      await expect(controller.unsubscribe({ token: 'bad' } as never, req)).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  // F-16 (RFC 8058): the List-Unsubscribe header's URL. A mail client POSTs `List-Unsubscribe=One-Click`
  // (form body, no JSON) to it; the token rides in the query string.
  describe('POST /unsubscribe/one-click', () => {
    it('reads the token from the query string and unsubscribes', async () => {
      const result = await controller.oneClick('tok.from.header', req);
      expect(service.unsubscribe).toHaveBeenCalledWith('tok.from.header');
      expect(result).toEqual({ unsubscribed: true, group: 'Messages' });
    });

    it('a missing token is the same invalid-token answer, not a crash', async () => {
      service.unsubscribe.mockRejectedValue(new BadRequestException({ error: UNSUBSCRIBE_TOKEN_INVALID }));
      await expect(controller.oneClick(undefined, req)).rejects.toBeInstanceOf(BadRequestException);
      expect(service.unsubscribe).toHaveBeenCalledWith('');
    });
  });

  describe('F-16 throttle (no global throttler exists): both POST routes, per client IP', () => {
    it('counts each call on the IP key with a window, and answers 429 past the limit without unsubscribing', async () => {
      await controller.oneClick('t', req);
      expect(redis.incr).toHaveBeenCalledWith('rl:unsubscribe:203.0.113.9');
      expect(redis.expire).toHaveBeenCalledWith('rl:unsubscribe:203.0.113.9', 60);
      redis.incr.mockResolvedValue(121);
      service.unsubscribe.mockClear();
      await expect(controller.unsubscribe({ token: 't' } as never, req)).rejects.toMatchObject({ status: 429 });
      await expect(controller.oneClick('t', req)).rejects.toMatchObject({ status: 429 });
      expect(service.unsubscribe).not.toHaveBeenCalled();
    });

    it('fails OPEN when Redis is down (incr answers 0): an opt-out is never lost to a rate limiter', async () => {
      redis.incr.mockResolvedValue(0);
      await expect(controller.oneClick('t', req)).resolves.toEqual({ unsubscribed: true, group: 'Messages' });
    });
  });

  describe('GET /unsubscribe/dev-token (hermetic e2e seam, like F-11/F-12)', () => {
    const prev = process.env['ENABLE_DEV_AUTH_SEAMS'];
    afterEach(() => (prev === undefined ? delete process.env['ENABLE_DEV_AUTH_SEAMS'] : (process.env['ENABLE_DEV_AUTH_SEAMS'] = prev)));

    it('404 unless ENABLE_DEV_AUTH_SEAMS is "true"', async () => {
      delete process.env['ENABLE_DEV_AUTH_SEAMS'];
      await expect(controller.devToken('aya@test.com', 'messages')).rejects.toBeInstanceOf(NotFoundException);
      expect(service.devUnsubscribeToken).not.toHaveBeenCalled();
    });

    it('returns the token of that address and category when opted in; 404 when there is none', async () => {
      process.env['ENABLE_DEV_AUTH_SEAMS'] = 'true';
      await expect(controller.devToken('aya@test.com', 'messages')).resolves.toEqual({ token: 'key.messages' });
      expect(service.devUnsubscribeToken).toHaveBeenCalledWith('aya@test.com', 'messages');
      service.devUnsubscribeToken.mockResolvedValue(null);
      await expect(controller.devToken('nobody@test.com', 'messages')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
