'use client';

// F-19 / P14 redesign: the section rail of /parametres. Plain anchor links (native keyboard nav);
// an IntersectionObserver highlights the current section via aria-current="location". Below the
// seven anchors the redesign draws « Aide & contact » and « Déconnexion » — they sit OUTSIDE the
// <nav> landmark so it keeps exactly the seven section links.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSession } from '../../lib/session';

const SECTIONS: { id: string; label: string }[] = [
  { id: 'notifications', label: 'Préférences de notification' },
  { id: 'confidentialite', label: 'Confidentialité' },
  { id: 'cookies', label: 'Cookies' },
  { id: 'securite', label: 'Sécurité' },
  { id: 'contenu-adulte', label: 'Contenu 18+' },
  { id: 'comptes-bloques', label: 'Comptes bloqués' },
  { id: 'mes-donnees', label: 'Mes données' },
];

/**
 * Sections are collapsible <details>; a nav click expands the target and collapses
 * the others (accordion), synchronously BEFORE the browser performs the anchor
 * scroll so the scroll position is computed against the collapsed layout.
 */
function openSection(id: string): void {
  SECTIONS.forEach(({ id: sectionId }) => {
    const el = document.getElementById(sectionId);
    if (el instanceof HTMLDetailsElement) el.open = sectionId === id;
  });
}

export default function SettingsNav() {
  const { logout } = useSession();
  const [current, setCurrent] = useState<string | null>(null);

  // Deep links (/parametres#securite) must land on an expanded section too.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id) openSection(id);
  }, []);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    // ponytail: IntersectionObserver scroll-spy; a click-only active state would also satisfy "indicated".
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.find((e) => e.isIntersecting);
        if (visible) setCurrent(visible.target.id);
      },
      { rootMargin: '-40% 0px -50% 0px' }
    );
    SECTIONS.forEach(({ id }) => {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    });
    return () => observer.disconnect();
  }, []);

  return (
    <aside className="ep-set-aside">
      <div className="ep-set-rail">
        <nav aria-label="Sections des paramètres" className="ep-set-nav">
          {SECTIONS.map(({ id, label }) => (
            <a
              key={id}
              href={`#${id}`}
              onClick={() => openSection(id)}
              aria-current={current === id ? 'location' : undefined}
              className="ep-set-navlink"
            >
              {label}
            </a>
          ))}
        </nav>
        <span aria-hidden="true" className="ep-set-sep" />
        <Link href="/contact" className="ep-set-navlink">
          Aide &amp; contact
        </Link>
        <button type="button" onClick={() => void logout()} className="ep-set-navlink ep-set-navlink--danger">
          Déconnexion
        </button>
      </div>
    </aside>
  );
}
