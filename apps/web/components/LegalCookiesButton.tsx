'use client';

// P25 « Pages légales » rail: « Cookies » reopens the F-13 consent banner (consent stays reopenable
// from every legal page — CNIL). The only client piece of the otherwise server-rendered LegalPage.
import { useCookieConsent } from '../lib/cookie-consent';

export default function LegalCookiesButton() {
  const { reopen } = useCookieConsent();
  return (
    <button type="button" onClick={reopen} className="ep-legal-navlink">
      Cookies
    </button>
  );
}
