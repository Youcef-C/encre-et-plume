import { describe, it, expect } from 'vitest';
import { NOTIF_LABEL, NOTIF_ICON, notificationHref } from '../lib/notifications';

// MR-3: a new donation tells the creator and leads to their « Dons » tab.
describe('notifications — donation (MR-3)', () => {
  it('has a label, an icon and leads to « Revenus » › « Dons »', () => {
    expect(NOTIF_LABEL.donation('Mira Kato')).toBe('Mira Kato vous a fait un don');
    expect(NOTIF_ICON.donation).toBeDefined();
    expect(notificationHref('donation', 'd1')).toBe('/revenus/dons');
  });
});
