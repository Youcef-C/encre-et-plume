'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ADMIN_SECTIONS } from './sections';

export default function AdminNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Sections de l'administration"
      style={{ display: 'flex', flexWrap: 'wrap', gap: 4, borderBottom: '2px solid var(--ink)', marginBottom: 24 }}
    >
      {ADMIN_SECTIONS.map(({ href, label }) => {
        const active = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? 'page' : undefined}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              minHeight: 44,
              padding: '0 16px',
              fontSize: 13,
              fontWeight: 700,
              textDecoration: 'none',
              color: active ? 'var(--paper)' : 'var(--ink)',
              background: active ? 'var(--ink)' : 'transparent',
              borderRadius: '4px 4px 0 0',
            }}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
