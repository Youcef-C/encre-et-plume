import { BadRequestException, Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type {
  NotificationPrefType,
  NotificationPreferenceRow,
  NotificationPreferencesResponse,
  PreferenceChange,
  UnsubscribeResponse,
} from '@encre-et-plume/shared';
import {
  NOTIFICATION_TYPES,
  NOTIFICATION_TYPE_META,
  NOTIF_TYPE_TO_PREF,
  PREFERENCE_MANDATORY,
  UNSUBSCRIBE_TOKEN_INVALID,
} from '@encre-et-plume/shared';
import type { NotifType } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { getJwtSecret } from '../auth/jwt-secret';

function getSecret(): string {
  return process.env['UNSUBSCRIBE_SECRET'] ?? getJwtSecret();
}

/**
 * F-16: the account's opaque unsubscribe key, a keyed hash of its id (HMAC-SHA256, base64url): it never contains nor
 * reveals the id. Stored once on the account (unique) so the public one-click link finds the account by it.
 */
export function unsubscribeKeyFor(accountId: string): string {
  return createHmac('sha256', getSecret()).update(`unsubscribe:${accountId}`).digest('base64url');
}

const invalidToken = () => new BadRequestException({ statusCode: 400, message: 'Token invalide.', error: UNSUBSCRIBE_TOKEN_INVALID });
/** Only a non-mandatory category can be turned off by a link. */
const optOutType = (type: string): NotificationPrefType | null => {
  const meta = NOTIFICATION_TYPE_META[type as NotificationPrefType];
  return meta && !meta.mandatory ? meta.type : null;
};

@Injectable()
export class NotificationPreferencesService {
  constructor(private readonly prisma: PrismaService) {}

  /** GET /me/notification-preferences — full matrix with defaults applied. */
  async getMatrix(accountId: string): Promise<NotificationPreferencesResponse> {
    // ponytail: single query; 5 types × 2 channels = max 10 rows — no pagination needed
    const rows = (await (this.prisma as never as {
      notificationPreference: { findMany: (q: unknown) => Promise<{ type: string; channel: string; enabled: boolean }[]> };
    }).notificationPreference.findMany({ where: { accountId } }));

    const stored = new Map<string, boolean>();
    for (const row of rows) {
      stored.set(`${row.type}:${row.channel}`, row.enabled);
    }

    const preferences: NotificationPreferenceRow[] = NOTIFICATION_TYPES.map((meta) => ({
      type: meta.type,
      group: meta.group,
      mandatory: meta.mandatory,
      inApp: stored.get(`${meta.type}:in_app`) ?? meta.defaultInApp,
      email: stored.get(`${meta.type}:email`) ?? meta.defaultEmail,
    }));

    return { preferences };
  }

  /** PATCH /me/notification-preferences — upsert changes; reject mandatory. */
  async applyChanges(accountId: string, changes: PreferenceChange[]): Promise<NotificationPreferencesResponse> {
    for (const change of changes) {
      const meta = NOTIFICATION_TYPE_META[change.type];
      if (!meta || meta.mandatory) {
        throw new BadRequestException({
          statusCode: 400,
          message: 'Cette préférence est obligatoire et ne peut pas être modifiée.',
          error: PREFERENCE_MANDATORY,
        });
      }
    }

    const db = (this.prisma as never as {
      notificationPreference: {
        upsert: (q: unknown) => Promise<unknown>;
      };
    }).notificationPreference;

    await Promise.all(
      changes.map((c) =>
        db.upsert({
          where: { accountId_type_channel: { accountId, type: c.type, channel: c.channel } },
          create: { accountId, type: c.type, channel: c.channel, enabled: c.enabled },
          update: { enabled: c.enabled },
        }),
      ),
    );

    return this.getMatrix(accountId);
  }

  /**
   * F-5 in-app seam: returns false when recipient opted-out of in-app for this NotifType.
   * Unmapped or mandatory types always return true.
   */
  async isInAppAllowed(accountId: string, notifType: NotifType): Promise<boolean> {
    const prefType = NOTIF_TYPE_TO_PREF[notifType];
    if (!prefType) return true; // unmapped — always send

    const meta = NOTIFICATION_TYPE_META[prefType];
    if (meta.mandatory) return true; // mandatory — always send

    const row = await (this.prisma as never as {
      notificationPreference: {
        findUnique: (q: unknown) => Promise<{ enabled: boolean } | null>;
      };
    }).notificationPreference.findUnique({
      where: { accountId_type_channel: { accountId, type: prefType, channel: 'in_app' } },
    });

    return row ? row.enabled : meta.defaultInApp;
  }

  /**
   * F-16: the account an e-mail goes to, read when it is queued AND again when it is sent: its CURRENT address, or null
   * when it is unknown or erased. For an opt-out e-mail (`type` given) also null when the account is banned or the
   * person turned that category off by e-mail; else the category's unsubscribe token (`<opaque key>.<category>`).
   */
  async recipient(
    accountId: string,
    type?: NotificationPrefType,
  ): Promise<{ accountId: string; email: string; unsubscribeToken?: string } | null> {
    const account = await this.prisma.account.findUnique({
      where: { id: accountId },
      select: { email: true, deletedAt: true, bannedAt: true, unsubscribeKey: true },
    });
    if (!account || account.deletedAt) return null;
    if (!type) return { accountId, email: account.email };
    if (account.bannedAt) return null;

    const row = await (this.prisma as never as {
      notificationPreference: {
        findUnique: (q: unknown) => Promise<{ enabled: boolean } | null>;
      };
    }).notificationPreference.findUnique({
      where: { accountId_type_channel: { accountId, type, channel: 'email' } },
    });
    if (!(row ? row.enabled : NOTIFICATION_TYPE_META[type].defaultEmail)) return null;

    return { accountId, email: account.email, unsubscribeToken: `${await this.ensureKey(accountId, account.unsubscribeKey)}.${type}` };
  }

  /** The stored key, set on the first opt-out e-mail (guarded on null: concurrent first sends write the same value). */
  private async ensureKey(accountId: string, stored: string | null): Promise<string> {
    if (stored) return stored;
    const key = unsubscribeKeyFor(accountId);
    await this.prisma.account.updateMany({ where: { id: accountId, unsubscribeKey: null }, data: { unsubscribeKey: key } });
    return key;
  }

  /** The hermetic e2e seam (GET /unsubscribe/dev-token, never in production): the token an e-mail to this address would carry. */
  async devUnsubscribeToken(email: string, type: string): Promise<string | null> {
    const category = optOutType(type);
    if (!category) return null;
    const account = await this.prisma.account.findUnique({ where: { email }, select: { id: true, deletedAt: true, unsubscribeKey: true } });
    if (!account || account.deletedAt) return null;
    return `${await this.ensureKey(account.id, account.unsubscribeKey)}.${category}`;
  }

  /**
   * POST /unsubscribe (and /unsubscribe/one-click): `<opaque key>.<category>`. The key is looked up on its unique column
   * (no id travels in the link); an unknown key, a mandatory or unknown category, or any other shape is the same 400.
   */
  async unsubscribe(token: string): Promise<UnsubscribeResponse> {
    const parts = token.split('.');
    if (parts.length !== 2 || !/^[A-Za-z0-9_-]{43}$/.test(parts[0]!)) throw invalidToken();
    const type = optOutType(parts[1]!);
    if (!type) throw invalidToken();

    const account = await this.prisma.account.findUnique({ where: { unsubscribeKey: parts[0]! }, select: { id: true } });
    if (!account) throw invalidToken();

    // Disable email for this category
    await (this.prisma as never as {
      notificationPreference: {
        upsert: (q: unknown) => Promise<unknown>;
      };
    }).notificationPreference.upsert({
      where: { accountId_type_channel: { accountId: account.id, type, channel: 'email' } },
      create: { accountId: account.id, type, channel: 'email', enabled: false },
      update: { enabled: false },
    });

    // AD-10: the unsubscribe link has no session, so it is not in the action log (the settings PATCH is).

    return { unsubscribed: true, group: NOTIFICATION_TYPE_META[type].group };
  }
}
