// The Studio (/projets, /projet/*) has its own chrome — the dark Studio bar + tab row of the redesign —
// so the site header, footer and Comptoir dock step aside there.
export function isStudioPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return pathname === '/projets' || pathname.startsWith('/projet/');
}

/** Full-focus surfaces with their own top bar — the Studio and the reader (redesign P3 draws the reader
 *  with its own 56px bar and no site header / footer / Comptoir dock). */
export function hidesSiteChrome(pathname: string | null | undefined): boolean {
  return isStudioPath(pathname) || isCreatePath(pathname) || !!pathname?.startsWith('/lecteur/');
}

/** « Créer un projet » / « Publier une illustration » (P16/P18) sit under the dark Studio bar. */
export function isCreatePath(pathname: string | null | undefined): boolean {
  return pathname === '/creer' || !!pathname?.startsWith('/creer/');
}

/**
 * P23/P24 — the auth pages replace the site header with the minimal AuthBar; onboarding draws its own
 * AuthBar (step counter + « Passer »), so the header renders nothing there.
 */
export function authBarFor(pathname: string | null | undefined): 'connexion' | 'inscription' | 'own' | null {
  if (!pathname) return null;
  if (pathname === '/connexion') return 'connexion';
  if (pathname === '/onboarding') return 'own';
  if (
    pathname === '/inscription' ||
    pathname === '/mot-de-passe-oublie' ||
    pathname === '/reinitialiser-mot-de-passe' ||
    pathname.startsWith('/verifier-email')
  )
    return 'inscription';
  return null;
}
