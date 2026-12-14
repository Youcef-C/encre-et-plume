'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { getAdminReportCounts } from '../../lib/api';
import { useEffectiveRole } from '../../lib/role';
import { ADMIN_SECTIONS } from './sections';
import { REPORTS_CHANGED } from './reportsEvents';

export default function AdminNav() {
  const pathname = usePathname();
  const { effectiveRole } = useEffectiveRole();
  const sections = ADMIN_SECTIONS.filter((s) => s.roles.includes(effectiveRole));
  // « Signalements [n] »: the open (à traiter) count. A failed fetch just hides the badge.
  const [pending, setPending] = useState<number | null>(null);
  const wantsReports = sections.some((s) => s.badge === 'reports');
  useEffect(() => {
    if (!wantsReports) return;
    let live = true;
    const load = () => getAdminReportCounts().then((c) => live && setPending(c.a_traiter)).catch(() => {});
    void load();
    window.addEventListener(REPORTS_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener(REPORTS_CHANGED, load);
    };
  }, [wantsReports, pathname]);
  return (
    <nav
      aria-label="Sections de l'administration"
      style={{ display: 'flex', flexWrap: 'wrap', gap: 4, borderBottom: '2px solid var(--ink)', marginBottom: 24 }}
    >
      {sections.map(({ href, label, badge }) => {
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
            {badge === 'reports' && pending ? (
              <span style={{ marginLeft: 8, fontSize: 11 }}>
                <b>{pending}</b>
                <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>{' à traiter'}</span>
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
