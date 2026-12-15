'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { getAdminContestCounts, getAdminEditorAccountCounts, getAdminReportCounts } from '../../lib/api';
import { useEffectiveRole } from '../../lib/role';
import { ADMIN_SECTIONS } from './sections';
import { REPORTS_CHANGED } from './reportsEvents';
import { EDITOR_ACCOUNTS_CHANGED } from './editorAccountsEvents';

export default function AdminNav() {
  const pathname = usePathname();
  const { effectiveRole } = useEffectiveRole();
  const sections = ADMIN_SECTIONS.filter((s) => s.roles.includes(effectiveRole));
  // « Signalements [n] » / « Comptes éditeurs [n] »: the open (à traiter) counts. A failed fetch just hides the badge.
  const [pending, setPending] = useState<number | null>(null);
  const [pendingEditors, setPendingEditors] = useState<number | null>(null);
  const wantsReports = sections.some((s) => s.badge === 'reports');
  const wantsEditors = sections.some((s) => s.badge === 'editors');
  // AD-9: « Concours [n] », the editors' contests waiting for approval (re-read on each navigation).
  const [pendingContests, setPendingContests] = useState<number | null>(null);
  const wantsContests = sections.some((s) => s.badge === 'contests');
  useEffect(() => {
    if (!wantsContests) return;
    let live = true;
    getAdminContestCounts().then((c) => live && setPendingContests(c.pending)).catch(() => {});
    return () => {
      live = false;
    };
  }, [wantsContests, pathname]);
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
  useEffect(() => {
    if (!wantsEditors) return;
    let live = true;
    const load = () => getAdminEditorAccountCounts().then((c) => live && setPendingEditors(c.pending)).catch(() => {});
    void load();
    window.addEventListener(EDITOR_ACCOUNTS_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener(EDITOR_ACCOUNTS_CHANGED, load);
    };
  }, [wantsEditors, pathname]);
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
            {(badge === 'reports' ? pending : badge === 'editors' ? pendingEditors : badge === 'contests' ? pendingContests : 0) ? (
              <span style={{ marginLeft: 8, fontSize: 11 }}>
                <b>{badge === 'reports' ? pending : badge === 'editors' ? pendingEditors : pendingContests}</b>
                <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>{' à traiter'}</span>
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
