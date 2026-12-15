// F-16: E-mail-safe HTML layout (inline styles, table-based, no web font fetched).
import { webOrigin } from '../../payments/payment-provider';

/** F-13: the legal page every e-mail links in its footer. */
const legalUrl = () => `${webOrigin()}/mentions-legales`;

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The redesign identity (CLAUDE.md « Design system »), constrained to what e-mail clients render: inline styles and
 * tables, solid colours (Outlook has no rgba: the 1px line is --line composited on its background), no web font
 * fetched (a third-party request from an e-mail, RGPD), so each stack falls back to installed faces. No red: it is
 * reserved for a main call to action, and the layout draws none.
 */
const T = {
  paper: '#ececec',
  surface: '#ffffff',
  ink: '#16130f',
  line: '#e0e0e0', // --line rgba(20,20,20,.13) on --surface
  muted: '#61615c', // --muted2
  dark: { paper: '#1b1b1d', surface: '#232325', ink: '#ececec', line: '#3b3b3d', muted: '#9c9c96' },
};
const DISPLAY = "Anton,Impact,'Arial Narrow Bold','Arial Narrow',Arial,sans-serif";
const BODY = "'Zen Kaku Gothic New',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/**
 * Wraps body HTML in the platform e-mail layout: grey paper, a white 4px card with a 1px line border, the wordmark
 * over a 2px ink rule, then the footer (the mentions légales, F-13; the unsubscribe link of an opt-out e-mail, F-15,
 * which EmailProcessor adds). Dark mode where it is cheap: clients that honour prefers-color-scheme swap the tokens.
 */
export function wrapHtml(opts: {
  title: string;
  bodyHtml: string;
  mandatory: boolean;
  unsubscribeUrl?: string;
}): string {
  const { title, bodyHtml, mandatory, unsubscribeUrl } = opts;
  const link = (href: string, label: string) =>
    `<a href="${esc(href)}" class="ep-muted" style="color:${T.muted};text-decoration:underline;">${label}</a>`;
  const unsub = !mandatory && unsubscribeUrl ? `${link(unsubscribeUrl, 'Se désabonner de ces e-mails')}<br>` : '';

  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${esc(title)}</title>
<style>
@media (prefers-color-scheme: dark) {
  .ep-paper { background-color:${T.dark.paper} !important; }
  .ep-card { background-color:${T.dark.surface} !important; border-color:${T.dark.line} !important; }
  .ep-ink { color:${T.dark.ink} !important; }
  .ep-rule { border-bottom-color:${T.dark.ink} !important; }
  .ep-foot { border-top-color:${T.dark.line} !important; }
  .ep-muted { color:${T.dark.muted} !important; }
}
</style>
</head>
<body class="ep-paper" style="margin:0;padding:0;background-color:${T.paper};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="ep-paper" style="background-color:${T.paper};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="ep-card" style="width:100%;max-width:600px;background-color:${T.surface};border:1px solid ${T.line};border-radius:4px;border-collapse:separate;">
  <tr>
    <td class="ep-ink ep-rule" style="padding:18px 24px 14px;border-bottom:2px solid ${T.ink};font-family:${DISPLAY};font-size:20px;font-weight:normal;line-height:1.2;letter-spacing:0.1em;text-transform:uppercase;color:${T.ink};">Encre &amp; Plume</td>
  </tr>
  <tr>
    <td class="ep-ink" style="padding:28px 24px 20px;font-family:${BODY};font-size:15px;line-height:1.6;color:${T.ink};">
      ${bodyHtml}
    </td>
  </tr>
  <tr>
    <td class="ep-muted ep-foot" style="padding:14px 24px 18px;border-top:1px solid ${T.line};font-family:${BODY};font-size:12px;line-height:1.7;color:${T.muted};">
      ${link(legalUrl(), 'Mentions légales')}<br>
      ${unsub}Encre &amp; Plume
    </td>
  </tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

/** Adds the plain-text footer: the mentions légales (F-13), and the unsubscribe link of an opt-out e-mail (F-15). */
export function wrapText(body: string, unsubscribeUrl?: string): string {
  const unsub = unsubscribeUrl ? `\nSe désabonner de ces e-mails : ${unsubscribeUrl}` : '';
  return `${body}\n\n--\nMentions légales : ${legalUrl()}${unsub}\n© Encre & Plume`;
}
