/** F-16: the money and date formats the e-mails share (the in-app notices use the same). */

/** « 5 € », « 22,60 € »: cents shown only when there are some. */
export const euros = (cents: number): string =>
  `${(cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })} €`;

/** « 8 janvier 2026 », Paris time. */
export const frDay = (d: Date): string => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' });
