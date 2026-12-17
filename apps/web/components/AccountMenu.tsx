'use client';

// The account menu behind the avatar — shared by the site top bar (Header) and the Studio bar.
// Redesign « Avatar de la barre, menu du compte »: the same menu serves everywhere; it is the only door
// to the personal pages.
import Link from 'next/link';
import { useState, useRef, useEffect, useCallback } from 'react';
import { useSession } from '../lib/session';
import { canReach, demoRolesEnabled, ROLE_LABELS, useEffectiveRole } from '../lib/role';
import { useUnreadCount, useUnreadCounts } from '../lib/unread';
import CountBadge from './CountBadge';
import { USER_ROLES, type UserRole } from '@encre-et-plume/shared';
import Parts from './Parts';

// Avatar fallback — redesign: halftone-dot disc, no ring.
export function AvatarFallback({ name, size = 30 }: { name: string; size?: number }) {
  const initials = name
    .split(' ')
    .map((w) => w[0] ?? '')
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: '#cfcfce',
        backgroundImage: 'radial-gradient(#16130f 1.4px, transparent 1.5px)',
        backgroundSize: '5px 5px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontFamily: 'var(--font-display)',
        fontSize: 11,
        // Initials stay for screen readers via the button label; the redesign draws a bare disc.
        color: 'transparent',
        flexShrink: 0,
      }}
    >
      {initials || '?'}
    </span>
  );
}

// ponytail: config array keeps role-gating in one place, no per-link copy/paste
const ROLE_LINKS: { role: UserRole; href: string; label: string }[] = [
  { role: 'maintainer', href: '/espace-redaction', label: 'Espace modération' },
  { role: 'editor',     href: '/espace-editeur',   label: 'Espace édition' },
  { role: 'admin',      href: '/admin',             label: 'Panneau admin' },
];

const DEMO_ROLES = USER_ROLES.map((role) => ({ role, label: ROLE_LABELS[role] }));

// Shared menuitem style — redesign account menu: 13px rows, no icons, a muted count on the right.
export const menuItemStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 9,
  width: '100%',
  padding: '8px 13px',
  border: 'none',
  fontSize: 13,
  fontWeight: 400,
  color: 'var(--ink)',
  textDecoration: 'none',
  textAlign: 'left',
  fontFamily: 'var(--font-body)',
  cursor: 'pointer',
};

const countStyle: React.CSSProperties = { marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)' };

function MenuSep() {
  return <div role="separator" style={{ height: 1, background: 'var(--line)', margin: '5px 0' }} />;
}

export default function AccountMenu({ variant = 'site' }: { variant?: 'site' | 'studio' }) {
  const { account, logout } = useSession();
  const { effectiveRole, setSimulatedRole } = useEffectiveRole();
  const unreadCount = useUnreadCount();
  const { counts } = useUnreadCounts();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const avatarButtonRef = useRef<HTMLButtonElement>(null);

  const gatedLinks = ROLE_LINKS.filter((l) => canReach(l.role, effectiveRole, account));

  // Role display for the account menu's header (real account role, not simulated)
  const roleLabel = account ? (DEMO_ROLES.find(r => r.role === account.role)?.label ?? account.role) : '';

  // Close dropdown when clicking outside
  useEffect(() => {
    if (!menuOpen) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [menuOpen]);

  // Keyboard nav: Escape closes + focuses avatar; ArrowDown/ArrowUp roving focus among menuitems
  const handleContainerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!menuOpen) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
        avatarButtonRef.current?.focus();
        return;
      }

      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;

      const focused = document.activeElement as HTMLElement;
      const isAvatarBtn = focused === avatarButtonRef.current;
      const items = Array.from(
        menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []
      );
      if (!items.length) return;
      const isMenuItem = items.includes(focused);
      if (!isAvatarBtn && !isMenuItem) return;

      e.preventDefault();
      const idx = items.indexOf(focused);
      if (e.key === 'ArrowDown') {
        items[(idx + 1) % items.length]?.focus();
      } else {
        items[(idx - 1 + items.length) % items.length]?.focus();
      }
    },
    [menuOpen]
  );

  const closeMenu = () => setMenuOpen(false);

  if (!account) return null;
  const initials = account.displayName.split(' ').map((w) => w[0] ?? '').slice(0, 2).join('').toUpperCase();

  return (
        <div ref={menuRef} onKeyDown={handleContainerKeyDown} style={{ position: 'relative', flexShrink: 0 }}>
          <button
            ref={avatarButtonRef}
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            aria-label={`Menu de ${account.displayName}${unreadCount > 0 ? `, ${unreadCount} notifications non lues` : ''}`}
            aria-expanded={menuOpen}
            aria-haspopup="true"
            style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', position: 'relative', minWidth: 30, minHeight: 30 }}
          >
            {account.avatar ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={account.avatar} alt="" width={30} height={30} style={{ borderRadius: '50%', objectFit: 'cover' }} />
            ) : variant === 'studio' ? (
              // Studio bar: the disc carries the initials + a caret (« MC ▾ »).
              <span
                aria-hidden="true"
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: '50%',
                  background: '#cfcfce',
                  backgroundImage: 'radial-gradient(#16130f 1.4px, transparent 1.5px)',
                  backgroundSize: '5px 5px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontFamily: 'var(--font-display)',
                  fontSize: 11,
                  color: '#16130f',
                }}
              >
                {initials}
              </span>
            ) : (
              <AvatarFallback name={account.displayName} />
            )}
            {unreadCount > 0 && (
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: -3,
                  right: -4,
                  background: 'var(--red)',
                  color: '#fff',
                  fontSize: 9,
                  fontWeight: 700,
                  padding: '1px 5px',
                  borderRadius: 4,
                  lineHeight: 1.3,
                }}
              >
                {unreadCount}
              </span>
            )}
          </button>

          {menuOpen && (
            <div
              role="menu"
              aria-label="Menu utilisateur"
              style={{
                position: 'absolute',
                top: 40,
                right: 0,
                zIndex: 50,
                width: 268,
                background: 'var(--surface)',
                border: '1px solid var(--ink)',
                borderRadius: 4,
                // Admins pass every gate, so the staff links make the menu taller than a laptop window:
                // keep it inside the viewport (below the header) and let it scroll.
                maxHeight: 'calc(100dvh - 72px)',
                overflowY: 'auto',
                overscrollBehavior: 'contain',
              }}
            >
              <div style={{ padding: '8px 13px 4px', fontSize: 10, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700 }}>
                <Parts lead items={[account.displayName, roleLabel.toLowerCase()]} />
              </div>
              <Link href={`/${account.slug}`} role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                Mon profil public
              </Link>
              <Link href="/projets" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                Mes projets
              </Link>
              {/* MR-3 / MR-5: « Revenus » (its « Aperçu » tab). Not drawn by the redesign's menu, which is
                  « the only door to the personal pages »: recorded deviation. */}
              <Link href="/revenus" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                Revenus
              </Link>
              <MenuSep />
              <Link href="/notifications" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                Notifications
                {/* Owner 2026-12-17: in-menu counts are red squares (the muted text was too easy to miss). */}
                <span style={{ marginLeft: 'auto' }}>
                  <CountBadge count={unreadCount} label={`${unreadCount} notifications non lues`} />
                </span>
              </Link>
              <Link href="/invitations" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                Invitations
              </Link>
              <Link href="/ma-liste" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                Ma liste &amp; coups de cœur
              </Link>
              {/* MR-4: the supporter's own subscriptions (not drawn by the redesign's menu either: deviation). */}
              <Link href="/mes-abonnements" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                Mes abonnements
              </Link>
              {/* MR-7: receipts and refund requests (not drawn either: deviation, beside « Mes abonnements »). */}
              <Link href="/mes-paiements" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                Mes paiements
              </Link>
              <Link href="/mes-candidatures" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                Mes candidatures
              </Link>
              {/* PE-4 (induced, not drawn): the talent's door to contract proposals besides their notification. */}
              {account.role === 'utilisateur' && (
                <Link href="/contrats" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                  Mes contrats
                </Link>
              )}
              {/* Owner rule 2026-12-16: a publisher account does not start calls for projects. */}
              {account.role !== 'editor' && (
                <Link href="/candidatures-recues" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                  Mes appels à projets
                  {counts.demandes > 0 && (
                    <span style={{ marginLeft: 'auto' }}>
                      <CountBadge count={counts.demandes} label={`${counts.demandes} demandes en attente`} />
                    </span>
                  )}
                </Link>
              )}
              <Link href="/contacts" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                Contacts
              </Link>

              {/* Induced: role spaces are not drawn in the redesign but are the only door to them. */}
              {gatedLinks.length > 0 && <MenuSep />}
              {gatedLinks.map(({ href, label }) => (
                <Link key={href} href={href} role="menuitem" onClick={closeMenu} className="ep-menu-item" style={{ ...menuItemStyle, fontWeight: 700 }}>
                  {label}
                  {href === '/admin' && (
                    <span style={countStyle}>
                      <CountBadge count={counts.signalements} label={`${counts.signalements} signalements à traiter`} />
                    </span>
                  )}
                </Link>
              ))}

              <MenuSep />
              <Link href="/parametres" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                Paramètres
              </Link>
              <Link href="/contact" role="menuitem" onClick={closeMenu} className="ep-menu-item" style={menuItemStyle}>
                Aide &amp; contact
              </Link>
              <MenuSep />
              <button
                type="button"
                role="menuitem"
                onClick={async () => {
                  setMenuOpen(false);
                  await logout();
                }}
                className="ep-menu-item"
                style={menuItemStyle}
              >
                Déconnexion
              </button>

              {/* Induced: the demo role switcher (F-2) is not drawn in the redesign; kept as the
                  menu's footer note so demos and the role suites can still switch roles. Never in a
                  deployed build unless it opts in (demoRolesEnabled). */}
              {demoRolesEnabled() && !account?.viewAs && (
                <div style={{ padding: '10px 13px', background: 'var(--surface2)', borderTop: '1px solid var(--line)' }}>
                  <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted2)', marginBottom: 7 }}>
                    <Parts
                      lead
                      items={[
                        'MODE DÉMO',
                        <>
                          RÔLE{' '}
                          <strong style={{ color: 'var(--red-text)' }}>
                            {DEMO_ROLES.find((r) => r.role === effectiveRole)?.label ?? effectiveRole}
                          </strong>
                        </>,
                      ]}
                    />
                  </div>
                  <fieldset
                    role="group"
                    aria-label="Changer de rôle (démo)"
                    style={{ border: 'none', padding: 0, margin: 0, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}
                  >
                    {DEMO_ROLES.map(({ role, label }) => (
                      <button
                        key={role}
                        type="button"
                        aria-label={label}
                        aria-pressed={effectiveRole === role}
                        onClick={() => setSimulatedRole(role === effectiveRole ? null : role)}
                        className="ep-toggle-btn"
                        style={{
                          textAlign: 'center',
                          border: '1px solid var(--line)',
                          borderRadius: 4,
                          padding: '5px 4px',
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                          background: effectiveRole === role ? 'var(--ink)' : 'var(--surface)',
                          color: effectiveRole === role ? 'var(--paper)' : 'var(--ink)',
                          fontFamily: 'var(--font-body)',
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </fieldset>
                </div>
              )}
            </div>
          )}
        </div>
  );
}
