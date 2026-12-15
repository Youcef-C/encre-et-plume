import { describe, it, expect } from 'vitest';
import { NOTIF_LABEL, NOTIF_ICON, notificationHref } from '../lib/notifications';

// MC-10 × AD-5: the sender of a removed message is told, with the motif and the contestation path.
describe('notifications — message removed (MC-10 × AD-5)', () => {
  it('has a fallback label, an icon, and leads to the contact page to contest', () => {
    expect(NOTIF_LABEL.message_removed('')).toBe("L'équipe éditoriale a retiré l'un de vos messages");
    expect(NOTIF_ICON.message_removed).toBeDefined();
    expect(notificationHref('message_removed', 'm1')).toBe('/contact');
  });
});
