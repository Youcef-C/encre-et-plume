import { describe, it, expect } from 'vitest';
import { NOTIF_LABEL, NOTIF_ICON, notificationHref, notificationLabel } from '../lib/notifications';

// AD-2: the person who filed a report hears the decision (the server message carries it).
describe('notifications — report outcome (AD-2)', () => {
  it('shows the server decision, with a fallback label, an icon and the inbox as its target', () => {
    expect(NOTIF_LABEL.report_outcome('')).toBe('Votre signalement a été examiné');
    expect(NOTIF_ICON.report_outcome).toBeDefined();
    expect(notificationHref('report_outcome', 'r1')).toBe('/notifications');
    const message = "Votre signalement sur « Néon Sutra » a été examiné : l'équipe éditoriale a pris les mesures nécessaires. Merci de votre vigilance.";
    expect(
      notificationLabel({ id: 'n1', type: 'report_outcome', area: 'autres', refId: 'r1', sourceUser: null, message, createdAt: '2026-12-15T10:00:00.000Z', readAt: null }),
    ).toBe(message);
  });
});
