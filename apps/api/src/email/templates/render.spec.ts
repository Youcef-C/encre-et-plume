// F-16: Template rendering tests — renderEmail() with layout.
import { renderEmail } from './render';

const VERIFY_PARAMS = {
  displayName: 'Yuki Moreau',
  verifyUrl: 'http://localhost:3000/verifier-email?token=abc123',
};

const RESET_PARAMS = {
  displayName: 'Yuki Moreau',
  resetUrl: 'http://localhost:3000/reinitialiser-mot-de-passe?token=secret-token-xyz',
};

const CHANGED_PARAMS = { displayName: 'Yuki Moreau' };
const WELCOME_PARAMS = { displayName: 'Yuki Moreau' };

describe('renderEmail — email_verification', () => {
  it('returns French subject containing "Encre & Plume"', () => {
    const { subject } = renderEmail('email_verification', VERIFY_PARAMS);
    expect(subject).toContain('Encre & Plume');
  });

  it('text contains verifyUrl and displayName', () => {
    const { text } = renderEmail('email_verification', VERIFY_PARAMS);
    expect(text).toContain('Yuki Moreau');
    expect(text).toContain('http://localhost:3000/verifier-email?token=abc123');
  });

  it('html is well-formed (contains <html and </html>)', () => {
    const { html } = renderEmail('email_verification', VERIFY_PARAMS);
    expect(html).toContain('<html');
    expect(html).toContain('</html>');
  });

  it('html contains the platform header wordmark', () => {
    const { html } = renderEmail('email_verification', VERIFY_PARAMS);
    expect(html).toContain('Encre');
    expect(html).toContain('Plume');
  });

  it('html contains mentions-légales footer placeholder', () => {
    const { html } = renderEmail('email_verification', VERIFY_PARAMS);
    expect(html).toContain('Mentions légales');
  });

  it('mandatory template html does NOT contain an unsubscribe link', () => {
    const { html } = renderEmail('email_verification', VERIFY_PARAMS);
    expect(html).not.toContain('désabonner');
  });
});

describe('renderEmail — password_reset', () => {
  it('French subject contains "Encre & Plume"', () => {
    const { subject } = renderEmail('password_reset', RESET_PARAMS);
    expect(subject).toContain('Encre & Plume');
  });

  it('text contains resetUrl, displayName, "1 heure", "ignorez"', () => {
    const { text } = renderEmail('password_reset', RESET_PARAMS);
    expect(text).toContain('Yuki Moreau');
    expect(text).toContain(RESET_PARAMS.resetUrl);
    expect(text).toContain('1 heure');
    expect(text.toLowerCase()).toContain('ignorez');
  });

  it('html is well-formed and has platform header + footer', () => {
    const { html } = renderEmail('password_reset', RESET_PARAMS);
    expect(html).toContain('<html');
    expect(html).toContain('Encre');
    expect(html).toContain('Mentions légales');
  });
});

describe('renderEmail — password_changed', () => {
  it('French subject contains "Encre & Plume"', () => {
    const { subject } = renderEmail('password_changed', CHANGED_PARAMS);
    expect(subject).toContain('Encre & Plume');
  });

  it('text contains displayName', () => {
    const { text } = renderEmail('password_changed', CHANGED_PARAMS);
    expect(text).toContain('Yuki Moreau');
  });

  it('html has header and footer', () => {
    const { html } = renderEmail('password_changed', CHANGED_PARAMS);
    expect(html).toContain('<html');
    expect(html).toContain('Mentions légales');
  });
});

describe('renderEmail — support_ticket_received (F-21)', () => {
  const SUPPORT_PARAMS = {
    ticketId: 'tkt-123',
    category: 'bug',
    name: 'Yuki Moreau',
    email: 'yuki@test.com',
    message: 'La page ne charge pas.',
    contextSummary: 'url: /oeuvre/x / UA: Firefox / requestId: req-9',
  };

  it('subject tags the ticket with category and id', () => {
    const { subject } = renderEmail('support_ticket_received', SUPPORT_PARAMS);
    expect(subject).toContain('[Support]');
    expect(subject).toContain('bug');
    expect(subject).toContain('tkt-123');
  });

  it('text carries name, reply-to email, message and contextSummary', () => {
    const { text } = renderEmail('support_ticket_received', SUPPORT_PARAMS);
    expect(text).toContain('Yuki Moreau');
    expect(text).toContain('yuki@test.com');
    expect(text).toContain('La page ne charge pas.');
    expect(text).toContain('url: /oeuvre/x / UA: Firefox / requestId: req-9');
  });

  it('html is well-formed', () => {
    const { html } = renderEmail('support_ticket_received', SUPPORT_PARAMS);
    expect(html).toContain('<html');
    expect(html).toContain('</html>');
  });
});

describe('renderEmail — welcome', () => {
  it('French subject (Bienvenue) contains "Encre & Plume"', () => {
    const { subject } = renderEmail('welcome', WELCOME_PARAMS);
    expect(subject).toContain('Encre & Plume');
    expect(subject.toLowerCase()).toContain('bienvenue');
  });

  it('text contains displayName and no token/URL', () => {
    const { text } = renderEmail('welcome', WELCOME_PARAMS);
    expect(text).toContain('Yuki Moreau');
    expect(text.split('\n--\n')[0]).not.toContain('http://'); // the body; the footer links the mentions légales
  });

  it('html is well-formed and mandatory (no unsubscribe)', () => {
    const { html } = renderEmail('welcome', WELCOME_PARAMS);
    expect(html).toContain('<html');
    expect(html).toContain('Mentions légales');
    expect(html).not.toContain('désabonner');
  });
});

describe('renderEmail — AD-13 sanctions and appeals', () => {
  const base = { displayName: 'Aya', reason: 'Spam répété', appealUrl: 'https://x.test/sanctions/appel?token=t' };
  it('support_reply quotes the original message and carries the answer, without em dash or point médian', () => {
    const { text, subject } = renderEmail('support_reply', { name: 'Yuki', reply: 'Corrigé hier.', original: 'Le lecteur plante\nPage 3' });
    expect(text).toContain('Corrigé hier.');
    expect(text).toContain('> Le lecteur plante\n> Page 3');
    expect(`${subject}${text}`).not.toMatch(/[—·]/);
  });
  it.each([
    ['account_banned', { ...base }],
    ['account_warned', { ...base }],
    ['account_suspended', { ...base, until: '20 décembre 2026 à 10:00' }],
  ] as const)('%s carries the motif and the appeal link, without em dash or point médian', (key, params) => {
    const { text, subject } = renderEmail(key, params);
    expect(text).toContain('Spam répété');
    expect(text).toContain('https://x.test/sanctions/appel?token=t');
    expect(`${subject}${text}`).not.toMatch(/[—·]/);
  });
  it('the suspension names its end date; the decision and the lift carry the staff note', () => {
    expect(renderEmail('account_suspended', { ...base, until: '20 décembre 2026' }).text).toContain("jusqu'au 20 décembre 2026");
    const d = renderEmail('appeal_decided', { displayName: 'Aya', decision: 'Sanction réduite', outcome: 'La suspension se termine le 20.', note: 'Dossier revu' });
    expect(d.text).toContain('Sanction réduite');
    expect(d.text).toContain('Dossier revu');
    expect(renderEmail('sanction_lifted', { displayName: 'Aya', level: 'Avertissement', note: 'Erreur' }).text).toContain('Erreur');
  });
});

describe('renderEmail — MR-6 × F-14 support page closed', () => {
  it('support_page_closed: the notice and « no further charge », mandatory, without em dash or point médian', () => {
    const notice = 'Une page de soutien que vous suiviez a fermé : votre abonnement de 5 € par mois est arrêté, aucun autre prélèvement ne sera effectué.';
    const { subject, text, html } = renderEmail('support_page_closed', { displayName: 'Léa', notice });
    expect(subject).toBe('Votre abonnement de soutien est arrêté | Encre & Plume');
    expect(text).toContain('Bonjour Léa,');
    expect(text).toContain(notice);
    expect(html).toContain('aucun autre prélèvement');
    expect(`${subject}${text}`).not.toMatch(/[—·]/);
  });
});

describe('renderEmail — layout (F-13 legal footer, F-15 unsubscribe line)', () => {
  const prev = process.env['WEB_ORIGIN'];
  beforeEach(() => (process.env['WEB_ORIGIN'] = 'https://web.test'));
  afterEach(() => (prev === undefined ? delete process.env['WEB_ORIGIN'] : (process.env['WEB_ORIGIN'] = prev)));

  it('the footer links the real mentions légales page (html and text), never a placeholder or a « · »', () => {
    const { html, text } = renderEmail('welcome', { displayName: 'Aya' });
    expect(html).toContain('href="https://web.test/mentions-legales"');
    expect(text).toContain('https://web.test/mentions-legales');
    expect(`${html}${text}`).not.toContain('MENTIONS_LEGALES_URL');
    expect(html).not.toMatch(/&middot;|·/);
  });
});

describe('renderEmail — user content is escaped in the HTML part', () => {
  it('a display name (or any title) carrying markup is shown as text, never interpreted', () => {
    const { html, text } = renderEmail('welcome', { displayName: '<img src=x onerror=alert(1)> & Cie' });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; Cie');
    expect(text).toContain('<img src=x onerror=alert(1)> & Cie'); // the plain-text part stays verbatim
  });
});

describe('renderEmail — Argent (MR-4 failed payment + relance, MR-6 payouts), mandatory', () => {
  const url = 'https://web.test/mes-abonnements';
  it('payment_failed, first attempt: the page, the amount, the next try, where to find the support', () => {
    const { subject, text, html } = renderEmail('payment_failed', { displayName: 'Léa', pageTitle: 'Lames de Brume', amount: '5,00 €', attempt: '1', nextAttempt: '18 décembre 2026', url });
    expect(subject).toBe("Le paiement de votre soutien n'a pas abouti | Encre & Plume");
    expect(text).toContain('Bonjour Léa,');
    expect(text).toContain('« Lames de Brume » (5,00 €)');
    expect(text).toContain('Une nouvelle tentative aura lieu le 18 décembre 2026.');
    expect(text).toContain(url);
    expect(html).not.toContain('désabonner'); // money mail: no opt-out
    expect(`${subject}${text}`).not.toMatch(/[—·]/);
  });

  it('payment_failed, a later attempt is the relance; with no next try it says the support ends', () => {
    const { subject, text } = renderEmail('payment_failed', { displayName: 'Léa', pageTitle: 'Lames de Brume', amount: '5,00 €', attempt: '3', url });
    expect(subject).toBe("Relance : le paiement de votre soutien n'a toujours pas abouti | Encre & Plume");
    expect(text).toContain("n'a toujours pas pu être prélevé");
    expect(text).toContain("C'était la dernière tentative");
    expect(text).not.toContain('Une nouvelle tentative');
    expect(`${subject}${text}`).not.toMatch(/[—·]/);
  });

  it('payout_sent: the net amount on its way, where to follow it', () => {
    const { subject, text } = renderEmail('payout_sent', { displayName: 'Aya', amount: '112,40 €', url: 'https://web.test/revenus/versements' });
    expect(subject).toBe('Votre versement de 112,40 € est en route | Encre & Plume');
    expect(text).toContain('112,40 €');
    expect(text).toContain('https://web.test/revenus/versements');
    expect(`${subject}${text}`).not.toMatch(/[—·]/);
  });

  it('payout_failed: the notice (same sentence as in the app) and where to fix it', () => {
    const notice = 'Votre banque a refusé le virement de 22,60 € : vérifiez votre IBAN dans Revenus, onglet Versements. La somme reste à votre disposition.';
    const { subject, text } = renderEmail('payout_failed', { displayName: 'Aya', notice, url: 'https://web.test/revenus/versements' });
    expect(subject).toBe("Votre versement n'a pas abouti | Encre & Plume");
    expect(text).toContain(notice);
    expect(text).toContain('https://web.test/revenus/versements');
    expect(`${subject}${text}`).not.toMatch(/[—·]/);
  });
});

describe('renderEmail — Modération: report_decided (PUB-6 × AD-2), mandatory', () => {
  it('actioned: thanks, what and when, that the team acted, never which measure', () => {
    const { subject, text, html } = renderEmail('report_decided', { displayName: 'Théo', target: 'un commentaire', date: '3 décembre 2026', outcome: 'actioned' });
    expect(subject).toBe('Votre signalement a été traité | Encre & Plume');
    expect(text).toContain('Bonjour Théo,');
    expect(text).toContain('votre signalement du 3 décembre 2026 concernant un commentaire');
    expect(text).toContain('a pris les mesures nécessaires');
    expect(html).not.toContain('désabonner');
    expect(`${subject}${text}`).not.toMatch(/[—·]/);
  });

  it('dismissed: no breach found, the content stays', () => {
    const { text } = renderEmail('report_decided', { displayName: 'Théo', target: 'une œuvre', date: '3 décembre 2026', outcome: 'dismissed' });
    expect(text).toContain("n'a pas relevé de manquement à la charte");
    expect(text).not.toContain('a pris les mesures nécessaires');
    expect(text).not.toMatch(/[—·]/);
  });
});

describe('renderEmail — Engagement (opt-out via F-15)', () => {
  const unsub = 'https://web.test/desabonnement?token=t';
  const plain = (subject: string, text: string) => expect(`${subject}${text}`).not.toMatch(/[—·]/);

  it('new_chapter: the work, the chapter, the link to read it, and the unsubscribe link (html footer and text)', () => {
    const { subject, text, html } = renderEmail('new_chapter', { displayName: 'Léa', workTitle: 'Lames de Brume', chapter: 'Chapitre 12 : La passe du nord', url: 'https://web.test/lecteur/lames-de-brume?chapitre=12', unsubscribeUrl: unsub });
    expect(subject).toBe('Nouveau chapitre : Lames de Brume | Encre & Plume');
    expect(text).toContain('« Lames de Brume » vient de publier : Chapitre 12 : La passe du nord.');
    expect(text).toContain('https://web.test/lecteur/lames-de-brume?chapitre=12');
    expect(html).toContain('Se désabonner');
    expect(html).toContain(unsub);
    expect(text).toContain(`Se désabonner de ces e-mails : ${unsub}`);
    plain(subject, text);
  });

  it('application_received: who applied to which call, where to answer', () => {
    const { subject, text } = renderEmail('application_received', { displayName: 'Aya', applicantName: 'Camille Roux', callTitle: 'Polar nocturne', url: 'https://web.test/candidatures-recues' });
    expect(subject).toBe('Nouvelle candidature : Polar nocturne | Encre & Plume');
    expect(text).toContain('Camille Roux a candidaté à votre appel « Polar nocturne ».');
    expect(text).toContain('https://web.test/candidatures-recues');
    plain(subject, text);
  });

  it('invitation_received: who proposes to collaborate, on which project when there is one', () => {
    const withProject = renderEmail('invitation_received', { displayName: 'Aya', senderName: 'Théo', projectTitle: 'Néon Sutra', url: 'https://web.test/invitations' });
    expect(withProject.subject).toBe('Théo vous propose de collaborer | Encre & Plume');
    expect(withProject.text).toContain('Théo vous propose de collaborer sur « Néon Sutra ».');
    const without = renderEmail('invitation_received', { displayName: 'Aya', senderName: 'Théo', url: 'https://web.test/invitations' });
    expect(without.text).toContain('Théo vous propose de collaborer.');
    plain(withProject.subject, `${withProject.text}${without.text}`);
  });

  it('application_answered: accepted or not retained, the call, where to see it', () => {
    const yes = renderEmail('application_answered', { displayName: 'Léa', callTitle: 'Polar nocturne', decision: 'accepted', url: 'https://web.test/mes-candidatures' });
    expect(yes.subject).toBe('Votre candidature est acceptée | Encre & Plume');
    expect(yes.text).toContain('Bonne nouvelle : votre candidature à « Polar nocturne » est acceptée.');
    const no = renderEmail('application_answered', { displayName: 'Léa', callTitle: 'Polar nocturne', decision: 'rejected', url: 'https://web.test/mes-candidatures' });
    expect(no.subject).toBe("Réponse à votre candidature | Encre & Plume");
    expect(no.text).toContain("Votre candidature à « Polar nocturne » n'a pas été retenue.");
    expect(no.text).toContain('https://web.test/mes-candidatures');
    plain(`${yes.subject}${no.subject}`, `${yes.text}${no.text}`);
  });

  it('support_received: a donation or a new supporter, the in-app sentence, where to see it', () => {
    const don = renderEmail('support_received', { displayName: 'Aya', kind: 'donation', notice: 'Théo a fait un don de 5 € à « Néon Sutra »', url: 'https://web.test/revenus/dons' });
    expect(don.subject).toBe('Vous avez reçu un don | Encre & Plume');
    expect(don.text).toContain('Théo a fait un don de 5 € à « Néon Sutra ».');
    const sub = renderEmail('support_received', { displayName: 'Aya', kind: 'subscription', notice: 'Théo vous soutient (palier Mécène)', url: 'https://web.test/revenus' });
    expect(sub.subject).toBe('Vous avez un nouveau soutien | Encre & Plume');
    expect(sub.text).toContain('Théo vous soutient (palier Mécène).');
    plain(`${don.subject}${sub.subject}`, `${don.text}${sub.text}`);
  });
});

describe('renderEmail — activity_digest (weekly, opt-out « Résumé d\'activité hebdomadaire »)', () => {
  it('the lines of the week, the inbox link, the unsubscribe link', () => {
    const { subject, text, html } = renderEmail('activity_digest', { displayName: 'Léa', summary: 'Messages : 3\nContrats : 1', url: 'https://web.test/notifications', unsubscribeUrl: 'https://web.test/desabonnement?token=t' });
    expect(subject).toBe('Votre semaine sur Encre & Plume');
    expect(text).toContain('Bonjour Léa,');
    expect(text).toContain('Messages : 3\nContrats : 1');
    expect(text).toContain('https://web.test/notifications');
    expect(html).toContain('https://web.test/desabonnement?token=t');
    expect(`${subject}${text}`).not.toMatch(/[—·]/);
  });
});

describe('renderEmail — layout: the redesign identity (CLAUDE.md « Design system »), e-mail-client safe', () => {
  const { html } = renderEmail('welcome', { displayName: 'Aya' });
  const optOut = renderEmail('new_chapter', { displayName: 'Aya', workTitle: 'Néon Sutra', chapter: 'Chapitre 3', url: 'https://web.test/lecteur/neon-sutra?chapitre=3', unsubscribeUrl: 'https://web.test/desabonnement?token=t' }).html;

  it('grey paper around a white card, ink text, 1px line borders, 4px radius, a 2px ink rule under the header', () => {
    expect(html).toMatch(/<body[^>]*background-color:#ececec/);
    expect(html).toMatch(/class="ep-card"[^>]*background-color:#ffffff;border:1px solid #e0e0e0;border-radius:4px/);
    expect(html).toContain('border-bottom:2px solid #16130f');
    expect(html).toContain('color:#16130f');
  });

  it('flat and quiet: no offset shadow, no old manga-zine paper, no serif, no red outside a call to action', () => {
    expect(html).not.toContain('box-shadow');
    expect(html).not.toContain('#f1ece1');
    expect(html).not.toMatch(/Georgia|radial-gradient/);
    expect(`${html}${optOut}`).not.toMatch(/#e8261c/i); // the layout draws no call to action
  });

  it('Anton first for the wordmark (Impact as the clean fallback), Zen Kaku Gothic New first for the body, no web font fetched', () => {
    expect(html).toMatch(/font-family:Anton,Impact,[^"]*sans-serif;[^"]*text-transform:uppercase[^>]*>Encre &amp; Plume</);
    expect(html).toContain("font-family:'Zen Kaku Gothic New',-apple-system,");
    expect(html).not.toMatch(/fonts\.googleapis|@import|<link/); // no third-party request from an e-mail (RGPD)
  });

  it('dark mode where it is cheap: color-scheme declared, the tokens swapped by a prefers-color-scheme block', () => {
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toMatch(/@media \(prefers-color-scheme: dark\)[\s\S]*\.ep-paper[^}]*#1b1b1d[\s\S]*\.ep-card[^}]*#232325[\s\S]*\.ep-ink[^}]*#ececec/);
  });

  it('the footer: mentions légales, then the unsubscribe link of an opt-out e-mail, in the muted grey', () => {
    expect(optOut).toMatch(/Mentions légales<\/a>[\s\S]*href="https:\/\/web\.test\/desabonnement\?token=t"[^>]*color:#61615c[^>]*>Se désabonner de ces e-mails</);
    expect(html).not.toContain('désabonner');
  });
});

describe('renderEmail — MR-7 receipts and refunds', () => {
  it('payment_receipt: the receipt number, date, what it paid for and the amount TTC, and where to download it', () => {
    const { subject, text } = renderEmail('payment_receipt', {
      displayName: 'Léa',
      receiptNumber: 'EP-000042',
      date: '3 décembre 2026',
      description: 'Abonnement, palier Mécène : Lames de Brume',
      amount: '5,00 €',
      paymentsUrl: 'https://encre.test/mes-paiements',
    });
    expect(subject).toBe('Votre reçu EP-000042 | Encre & Plume');
    expect(text).toContain('Bonjour Léa,');
    expect(text).toContain('Reçu n° EP-000042');
    expect(text).toContain('3 décembre 2026');
    expect(text).toContain('Abonnement, palier Mécène : Lames de Brume');
    expect(text).toContain('Montant payé : 5,00 €');
    expect(text).not.toContain('TTC');
    expect(text).toContain('https://encre.test/mes-paiements');
    expect(`${subject}${text}`).not.toMatch(/[—·]/);
  });

  it('fix round 2 (C. conso L221-13): a subscription receipt confirms the express request and the waiver of withdrawal', () => {
    const waiver = "Le 3 décembre 2026, vous avez demandé l'accès immédiat aux contenus de cet abonnement et reconnu perdre votre droit de rétractation (article L. 221-28 du Code de la consommation).";
    const base = { displayName: 'Léa', receiptNumber: 'EP-000042', date: '3 décembre 2026', description: 'Abonnement, palier Mécène : Lames de Brume', amount: '5,00 €', paymentsUrl: 'https://encre.test/mes-paiements' };
    expect(renderEmail('payment_receipt', { ...base, waiver }).text).toContain(waiver);
    expect(renderEmail('payment_receipt', base).text).not.toContain('rétractation'); // a gift asks for nothing
  });

  it('AD-12 finance_notice: an admin change to the person\'s money (payouts frozen, a balance adjusted, a support cancelled), mandatory', () => {
    const notice = "Votre solde de versements a été ajusté de +7,50 € par l'équipe Encre & Plume : écart de rapprochement.";
    const { subject, text, html } = renderEmail('finance_notice', { displayName: 'Léa', notice });
    expect(subject).toBe('Un changement sur votre argent | Encre & Plume');
    expect(text).toContain(notice);
    expect(text).toContain('« Revenus »');
    expect(html).not.toContain('Se désabonner');
    expect(`${subject}${text}`).not.toMatch(/[—·]/);
  });

  it('refund_update: the notice, mandatory, without em dash or point médian', () => {
    const notice = 'Votre demande de remboursement de 5,00 € est acceptée : le remboursement est en cours.';
    const { subject, text } = renderEmail('refund_update', { displayName: 'Léa', notice });
    expect(subject).toBe('Votre remboursement | Encre & Plume');
    expect(text).toContain(notice);
    expect(`${subject}${text}`).not.toMatch(/[—·]/);
  });
});
