'use client';

// In-app back navigation (owner 2026-12-14: « there are no back buttons anywhere »). A small stack of the
// pages visited in this tab, mirrored from client navigations, so a back button can say WHERE it goes
// (« Retour au classement ») and use the real browser history to get there (scroll + filters intact).
// ponytail: one stack in sessionStorage keyed on pathname; a query-only change (filters, ?ch=) updates the
// top entry instead of pushing. Good enough for labels — the browser history stays the source of truth.
import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

const KEY = 'ep-nav-stack';
const pathOf = (url: string) => url.split('?')[0]!;

function read(): string[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function write(stack: string[]) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(stack.slice(-30)));
  } catch {
    /* private mode — back buttons fall back to their parent page */
  }
}

/** Mounted once in the root layout, BEFORE the page, so the stack is current when a page reads it. */
export function NavHistory() {
  const pathname = usePathname();
  const popped = useRef(false);
  useEffect(() => {
    const onPop = () => (popped.current = true);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    if (!pathname) return;
    const url = pathname + window.location.search;
    const stack = read();
    if (stack.length && pathOf(stack.at(-1)!) === pathname) stack[stack.length - 1] = url;
    else if (popped.current && stack.length >= 2 && pathOf(stack.at(-2)!) === pathname) {
      stack.pop(); // browser / in-app back
      stack[stack.length - 1] = url;
    } else stack.push(url);
    popped.current = false;
    write(stack);
  }, [pathname]);
  return null;
}

/** The in-app page before this one — null when the visit started here (or in a fresh tab). */
export function previousPage(): string | null {
  if (typeof window === 'undefined' || window.history.length < 2) return null;
  const stack = read();
  return stack.length >= 2 ? stack.at(-2)! : null;
}

const NAMED: Record<string, string> = {
  '/': 'Retour à l’accueil',
  '/decouvrir': 'Retour au catalogue',
  '/classement': 'Retour au classement',
  '/actualites': 'Retour aux actualités',
  '/galerie': 'Retour à la galerie',
  '/ma-liste': 'Retour à ma liste',
  '/reprendre': 'Retour à mes lectures',
  '/trouver': 'Retour aux partenaires',
  '/appels': 'Retour aux appels',
  '/notifications': 'Retour aux notifications',
  '/contacts': 'Retour aux contacts',
  '/invitations': 'Retour aux invitations',
  '/mes-candidatures': 'Retour à mes candidatures',
  '/candidatures-recues': 'Retour aux candidatures',
  '/espace-editeur': 'Retour à l’espace éditeur',
  '/projets': 'Retour au studio',
  '/parametres': 'Retour aux paramètres',
};
const PREFIXED: [string, string][] = [
  ['/oeuvre/', 'Retour à l’œuvre'],
  ['/actualites/', 'Retour à l’article'],
  ['/illustration/', 'Retour à l’illustration'],
  ['/lecteur/', 'Retour à la lecture'],
  ['/collection/', 'Retour à la collection'],
  ['/projet/', 'Retour au studio'],
];
// One-segment paths not in NAMED are profiles (/[slug]).
const RESERVED = /^\/(admin|cgu|charte|confidentialite|connexion|contact|creer|inscription|mentions-legales|onboarding)(\/|$)/;

/** « Retour au classement » for /classement?…, « Retour au profil » for /dr1-camille-roux, else « Retour ». */
export function backLabel(url: string): string {
  const path = pathOf(url);
  if (NAMED[path]) return NAMED[path]!;
  const hit = PREFIXED.find(([p]) => path.startsWith(p));
  if (hit) return hit[1];
  if (/^\/[^/]+$/.test(path) && !RESERVED.test(path)) return 'Retour au profil';
  return 'Retour';
}
