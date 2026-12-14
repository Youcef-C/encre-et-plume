'use client';

// F-1 slice: logo + "Se connecter" / avatar + "Déconnexion"
// F-2 adds: role-gated dropdown links, demo role switcher
// F-4 adds: primary nav, search entry point, full avatar dropdown, unread badge,
//           contextual "＋ Poster" button, keyboard a11y
// Header structure mirrors the redesign's top bar (Plateforme - Ecrans, first bar of every frame).
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState, useRef, useEffect } from 'react';
import { useSession } from '../lib/session';
import SearchOverlay from './SearchOverlay';
import AccountMenu, { menuItemStyle } from './AccountMenu';
import { authBarFor, hidesSiteChrome } from '../lib/studio';
import AuthBar from './AuthBar';
import { anchoredPanelStyle, useAnchoredPopover } from './useAnchoredPopover';
import { CaretDownIcon, MenuIcon, SearchIcon, XIcon } from './icons';

// Redesign top bar: five primary links in this order — the logo is the way home, « Accueil » and
// « Lire » are gone. Actualités/Calendrier 404 until their epics land — rendered per replica.
const NAV_LINKS = [
  { href: '/decouvrir',  label: 'Découvrir'  },
  { href: '/galerie',    label: 'Galerie'    },
  { href: '/actualites', label: 'Actualités' },
  { href: '/trouver',    label: 'Trouver'    },
  { href: '/calendrier', label: 'Calendrier' },
] as const;

// §11 — "Trouver" is a nav dropdown with two destinations.
const TROUVER_LINKS = [
  { href: '/trouver', label: 'Trouver des partenaires' },
  { href: '/appels',  label: 'Appels à projets' },
] as const;

// Desktop nav "Trouver" disclosure: a menu button opening two links, anchored (floating-layer rule).
function TrouverNav({ pathname }: { pathname: string }) {
  const [open, setOpen] = useState(false);
  const isActive = TROUVER_LINKS.some((l) => l.href === pathname);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    open,
    (restoreFocus) => {
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    { width: 250 },
  );

  return (
    <div ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="ep-nav-link"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-current={isActive ? 'page' : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
      >
        Trouver <CaretDownIcon size={10} />
      </button>
      {open && (
        <div
          ref={panelRef}
          role="menu"
          aria-label="Trouver"
          // The panel opens under the trigger's LEFT edge (the hook aligns right edges by default).
          style={{ ...anchoredPanelStyle({ top: pos.top, left: Math.max(8, pos.left + 250 - (triggerRef.current?.offsetWidth ?? 0)) }, 250), zIndex: 50 }}
        >
          {TROUVER_LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              role="menuitem"
              className="ep-menu-item"
              onClick={() => setOpen(false)}
              style={{ ...menuItemStyle, padding: '10px 13px' }}
            >
              {l.label}
              <span aria-hidden="true" style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)' }}>
                {l.href === '/trouver' ? 'profils' : 'appels'}
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

// ponytail: POSTER_PAGES / PosterButton removed — user confirmed no poster button in nav

export default function Header() {
  const { account, loading } = useSession();
  const pathname = usePathname();
  // Remember the page we navigated FROM (client-side nav leaves document.referrer stale), so the
  // /contact bug-report can attach the previous page instead of the contact page itself.
  const prevPathRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevPathRef.current;
    if (prev && prev !== pathname && prev !== '/contact') {
      sessionStorage.setItem('ep:prevPath', prev);
    }
    prevPathRef.current = pathname;
  }, [pathname]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const searchButtonRef = useRef<HTMLButtonElement>(null);

  // The Studio / reader / « Créer » draw their own bar — the site header steps aside there.
  if (hidesSiteChrome(pathname)) return null;
  // P23 auth pages: the minimal bar (logo + « S'inscrire » / « Se connecter »); P24 onboarding draws
  // its own bar.
  const auth = authBarFor(pathname);
  if (auth === 'own') return null;
  if (auth) return <AuthBar mode={auth} />;

  return (
    <header className="ep-header">
      {/* Logo — redesign: 18px red drop + Anton 17px tracked; it is the way home. */}
      <Link
        href="/"
        aria-label="Encre & Plume, accueil"
        style={{ display: 'flex', alignItems: 'center', gap: 9, textDecoration: 'none', color: 'var(--ink)', flexShrink: 0 }}
      >
        <span
          aria-hidden="true"
          style={{ width: 18, height: 18, background: 'var(--red)', borderRadius: '50% 50% 50% 3px', display: 'inline-block', flexShrink: 0 }}
        />
        <span className="ep-logo-text">Encre &amp; Plume</span>
      </Link>

      {/* Mobile hamburger — shown only ≤1024px via CSS (.ep-hamburger) */}
      <button
        type="button"
        className="ep-hamburger"
        aria-label="Ouvrir la navigation"
        aria-expanded={mobileNavOpen}
        aria-controls="ep-mobile-nav"
        onClick={() => setMobileNavOpen((o) => !o)}
      >
        {mobileNavOpen ? <XIcon size={18} /> : <MenuIcon size={18} />}
      </button>

      {/* Primary nav (desktop; hidden ≤1024px) */}
      <nav aria-label="Navigation principale" className="ep-nav-desktop">
        {NAV_LINKS.map(({ href, label }) => {
          if (href === '/trouver') return <TrouverNav key={href} pathname={pathname} />;
          return (
            <Link
              key={href}
              href={href}
              aria-current={pathname === href ? 'page' : undefined}
              className="ep-nav-link"
            >
              {label}
            </Link>
          );
        })}
      </nav>

      {/* Mobile nav drawer — the same links, plus the right-hand entries the bar hides ≤1024px */}
      {mobileNavOpen && (
        <nav id="ep-mobile-nav" className="ep-mobile-nav" aria-label="Navigation principale (mobile)">
          {NAV_LINKS.flatMap(({ href, label }) =>
            // Inside the hamburger the « Trouver » menu degrades to its two plain entries.
            (href === '/trouver' ? [...TROUVER_LINKS] : [{ href, label }]).map((l) => (
              <Link
                key={l.href}
                href={l.href}
                aria-current={pathname === l.href ? 'page' : undefined}
                className="ep-mobile-nav-link"
                onClick={() => setMobileNavOpen(false)}
              >
                {l.label}
              </Link>
            )),
          )}
          {account && (
            <>
              <Link href="/ma-liste" className="ep-mobile-nav-link" aria-current={pathname === '/ma-liste' ? 'page' : undefined} onClick={() => setMobileNavOpen(false)}>
                Ma liste
              </Link>
              <Link href="/projets" className="ep-mobile-nav-link" aria-current={pathname === '/projets' ? 'page' : undefined} onClick={() => setMobileNavOpen(false)}>
                Studio
              </Link>
            </>
          )}
          <button
            type="button"
            className="ep-mobile-nav-link"
            onClick={() => {
              setMobileNavOpen(false);
              setSearchOpen(true);
            }}
          >
            <SearchIcon size={14} /> Rechercher
          </button>
        </nav>
      )}

      {/* Search field — owner 2026-12-13: larger, centred in the bar's free space. Opens the F-7 overlay. */}
      <div className="ep-search-slot">
      <button
        ref={searchButtonRef}
        type="button"
        aria-label="Rechercher"
        aria-haspopup="dialog"
        aria-expanded={searchOpen}
        onClick={() => setSearchOpen(true)}
        className="ep-search-btn ep-search-desktop"
      >
        <SearchIcon size={14} />
        <span className="ep-search-label">Rechercher des œuvres, des artistes, des illustrations…</span>
      </button>
      </div>

      <SearchOverlay
        open={searchOpen}
        onClose={() => {
          setSearchOpen(false);
          searchButtonRef.current?.focus();
        }}
      />

      {/* Ma liste + Studio — signed-in only */}
      {account && (
        <>
          <Link
            href="/ma-liste"
            aria-current={pathname === '/ma-liste' ? 'page' : undefined}
            className="ep-bar-link ep-pill-desktop"
          >
            Ma liste
          </Link>
          <Link
            href="/projets"
            aria-current={pathname === '/projets' ? 'page' : undefined}
            className="ep-bar-btn ep-pill-desktop"
          >
            Studio
          </Link>
        </>
      )}

      {loading ? (
        <div aria-hidden="true" style={{ width: 30, height: 30, borderRadius: '50%', background: 'var(--chip)', opacity: 0.6 }} />
      ) : account ? (
        <AccountMenu />
      ) : (
        <Link href="/connexion" className="ep-bar-btn">
          Se connecter
        </Link>
      )}
    </header>
  );
}
