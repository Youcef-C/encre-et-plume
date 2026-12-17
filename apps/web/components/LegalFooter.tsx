'use client';

// F-13: Global legal footer — redesign rail band, responsive wrap.
// Mounted in layout.tsx below <main>; always visible.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCookieConsent } from '../lib/cookie-consent';
import { hidesSiteChrome } from '../lib/studio';
import { opensEditorSpace, useEffectiveRole } from '../lib/role';
import { useSession } from '../lib/session';

const LINKS = [
  { href: '/cgu', label: 'CGU' },
  // Integral part of the CGU (CGU art. 2 & 3) — served like the other legal documents.
  { href: '/charte', label: 'Charte de la communauté' },
  // The full names stay as accessible names (they contain the visible word — WCAG 2.5.3).
  { href: '/confidentialite', label: 'Confidentialité', name: 'Politique de confidentialité' },
  { href: '/mentions-legales', label: 'Mentions légales' },
  { href: '/contact', label: 'Contact', name: 'Aide & contact' },
  // Task 26: the publishers' door (a member asks for the publisher space there; not drawn by the redesign).
  { href: '/espace-editeur', label: "Maisons d'édition" },
] as const satisfies readonly { href: string; label: string; name?: string }[];

// Redesign footer (Studio - Directions, 4A Accueil): rail band, brand, five links, tagline.
export default function LegalFooter() {
  const { reopen } = useCookieConsent();
  const pathname = usePathname();
  const { account } = useSession();
  const { effectiveRole } = useEffectiveRole();
  // The publishers' door only where it opens (EditorGate): the moderation would land on a 404.
  const links = LINKS.filter((l) => l.href !== '/espace-editeur' || opensEditorSpace(effectiveRole, account));
  // The Studio is a full-height work surface with its own chrome — no site footer there.
  if (hidesSiteChrome(pathname)) return null;

  return (
    <footer aria-label="Informations légales" className="ep-footer">
      <span className="ep-footer-brand">Encre &amp; Plume</span>
      <nav aria-label="Liens légaux" className="ep-footer-links">
        {links.map((l) => (
          <Link key={l.href} href={l.href} className="ep-footer-link" aria-label={'name' in l ? l.name : undefined}>
            {l.label}
          </Link>
        ))}
        {/* Induced: not drawn, but consent must stay reopenable from every page (F-13 / CNIL). */}
        <button type="button" onClick={reopen} className="ep-footer-link" aria-label="Gérer les cookies">
          Cookies
        </button>
      </nav>
      <span className="ep-footer-tagline">Plateforme française de collaboration manga</span>
    </footer>
  );
}
