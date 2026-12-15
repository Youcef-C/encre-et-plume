// F-15: Notification & e-mail preferences shared contracts.

import type { NotifType } from './notification.js';

/** User-facing notification categories that exist TODAY. Later stories register new keys. */
export type NotificationPrefType =
  | 'messages'
  | 'applications'
  | 'releases'     // F-16: new chapters of what the person follows
  | 'reactions'
  | 'digest'       // F-16: the weekly activity digest (e-mail only)
  | 'account'      // mandatory (Compte & sécurité)
  | 'moderation';  // mandatory (Modération)

export type NotificationChannel = 'in_app' | 'email';

export interface NotificationTypeMeta {
  type: NotificationPrefType;
  /** French group label shown as the fieldset legend. */
  group: string;
  defaultInApp: boolean;
  defaultEmail: boolean;
  /** Locked on both channels; never disableable. */
  mandatory: boolean;
  /** F-16: an e-mail with no in-app counterpart (the digest): only the e-mail switch is shown. */
  emailOnly?: boolean;
}

/** Ordered — drives the UI render order. Only categories with real meaning today. */
export const NOTIFICATION_TYPES: NotificationTypeMeta[] = [
  { type: 'messages',     group: 'Messages',                defaultInApp: true, defaultEmail: true, mandatory: false },
  { type: 'applications', group: 'Demandes & candidatures', defaultInApp: true, defaultEmail: true, mandatory: false },
  { type: 'releases',     group: 'Nouveaux chapitres',      defaultInApp: true, defaultEmail: true, mandatory: false },
  { type: 'reactions',    group: 'Soutiens & réactions',    defaultInApp: true, defaultEmail: true, mandatory: false },
  { type: 'digest',       group: "Résumé d'activité hebdomadaire", defaultInApp: false, defaultEmail: true, mandatory: false, emailOnly: true },
  { type: 'account',      group: 'Compte & sécurité',       defaultInApp: true, defaultEmail: true, mandatory: true  },
  { type: 'moderation',   group: 'Modération',              defaultInApp: true, defaultEmail: true, mandatory: true  },
];

export const NOTIFICATION_TYPE_META: Record<NotificationPrefType, NotificationTypeMeta> =
  Object.fromEntries(NOTIFICATION_TYPES.map((m) => [m.type, m])) as Record<NotificationPrefType, NotificationTypeMeta>;

// E-mail enforcement: each opt-out e-mail names its category in the F-16 catalog (EMAIL_TEMPLATES[k].pref).

/**
 * In-app enforcement: NotifType → preference category.
 * Unmapped NotifTypes = always send (no toggle yet).
 */
export const NOTIF_TYPE_TO_PREF: Partial<Record<NotifType, NotificationPrefType>> = {
  message:     'messages',
  application: 'applications',
  like:        'reactions',
  report:      'moderation',
  moderation:  'moderation', // AD-4: mandatory, a revoke is never silent
  report_outcome: 'moderation', // AD-2: the decision on a report you filed
  message_removed: 'moderation', // MC-10 × AD-5: mandatory, a removal is never silent
  system:      'account',
  // F-16: the types that have an e-mail follow the same category in the app.
  release:              'releases',
  invitation:           'applications',
  application_accepted: 'applications',
  application_rejected: 'applications',
  support:              'reactions',
  donation:             'reactions',
};

// ── DTOs ─────────────────────────────────────────────────────────────────────

export interface NotificationPreferenceRow {
  type: NotificationPrefType;
  group: string;
  mandatory: boolean;
  inApp: boolean;   // resolved (stored row ?? defaultInApp)
  email: boolean;   // resolved (stored row ?? defaultEmail)
}

export interface NotificationPreferencesResponse {
  preferences: NotificationPreferenceRow[];
}

export interface PreferenceChange {
  type: NotificationPrefType;
  channel: NotificationChannel;
  enabled: boolean;
}

export interface UpdateNotificationPreferencesRequest {
  changes: PreferenceChange[];
}

export type UpdateNotificationPreferencesResponse = NotificationPreferencesResponse;

export interface UnsubscribeRequest { token: string; }
export interface UnsubscribeResponse { unsubscribed: true; group: string; }

// Error codes (ApiError.error)
export const UNSUBSCRIBE_TOKEN_INVALID = 'UNSUBSCRIBE_TOKEN_INVALID';
export const PREFERENCE_MANDATORY = 'PREFERENCE_MANDATORY';
