import { describe, it, expect } from 'vitest';
import { NOTIF_LABEL, NOTIF_ICON, notificationHref } from '../lib/notifications';

// PE-4: the talent's notifications lead to Mes contrats, the editor's replies to the editor contracts page.
describe('notifications, contracts (PE-4)', () => {
  it('labels both directions (the server usually overrides with the house or talent name)', () => {
    expect(NOTIF_LABEL.contract('Kana Ito')).toBe('Kana Ito vous propose un contrat');
    expect(NOTIF_LABEL.contract_reply('Yuki Moreau')).toBe('Yuki Moreau a répondu à votre proposition de contrat');
  });

  it('routes each side to its own contracts page, with an icon', () => {
    expect(notificationHref('contract', 'c1')).toBe('/contrats');
    expect(notificationHref('contract_reply', 'c1')).toBe('/espace-editeur/contrats');
    expect(NOTIF_ICON.contract).toBeDefined();
    expect(NOTIF_ICON.contract_reply).toBeDefined();
  });
});
