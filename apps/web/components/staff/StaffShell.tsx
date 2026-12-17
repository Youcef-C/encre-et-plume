'use client';

// Task 23: the one side panel of every staff space (/admin, /espace-redaction, /espace-editeur). Sticky sidebar from
// 1024px (eyebrow, h1, the space's sections with their pending-count badges, then links to the other spaces), a
// « Sections » disclosure above the content below it, and the content full width (Task 5b's admin shell, shared).
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { getAdminContestCounts, getAdminEditorAccountCounts, getAdminReportCounts } from '../../lib/api';
import { REPORTS_CHANGED } from '../admin/reportsEvents';
import { EDITOR_ACCOUNTS_CHANGED } from '../admin/editorAccountsEvents';
import './staff-shell.css';

export interface StaffSection {
  href: string;
  label: string;
  /** A pending-count source shown beside the label. */
  badge?: 'reports' | 'editors' | 'contests';
  /** Where a badged item links: the queue the badge counts (the current-section match still uses `href`). */
  queueHref?: string;
}

export interface StaffLink {
  href: string;
  label: string;
}

const srOnly = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const;
const matches = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/** A count from `load`, re-read on each navigation and on `event`; a failed fetch just hides the badge. */
function usePending(wanted: boolean, pathname: string, load: () => Promise<number>, event?: string): number | null {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const read = () => load().then((v) => live && setN(v)).catch(() => {});
    void read();
    if (event) window.addEventListener(event, read);
    return () => {
      live = false;
      if (event) window.removeEventListener(event, read);
    };
  }, [wanted, pathname]); // eslint-disable-line react-hooks/exhaustive-deps -- `load` is rebuilt each render but always fetches the same count, so it need not re-run the effect
  return n;
}

export function StaffNav({ label, sections, extraLinks = [] }: { label: string; sections: readonly StaffSection[]; extraLinks?: readonly StaffLink[] }) {
  const pathname = usePathname();
  const wants = (b: StaffSection['badge']) => sections.some((s) => s.badge === b);
  const counts = {
    reports: usePending(wants('reports'), pathname, () => getAdminReportCounts().then((c) => c.a_traiter), REPORTS_CHANGED),
    editors: usePending(wants('editors'), pathname, () => getAdminEditorAccountCounts().then((c) => c.pending), EDITOR_ACCOUNTS_CHANGED),
    contests: usePending(wants('contests'), pathname, () => getAdminContestCounts().then((c) => c.pending)), // AD-9
  };
  // The most specific match is current, so a space's overview (its root) is not current on its sub-pages.
  const current = sections.filter((s) => matches(pathname, s.href)).sort((a, b) => b.href.length - a.href.length)[0];
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);
  return (
    <nav aria-label={label} className="adm-nav" data-open={open}>
      <button type="button" className="adm-nav-toggle" aria-expanded={open} aria-controls="adm-nav-list" onClick={() => setOpen((o) => !o)}>
        Sections{current ? ` : ${current.label}` : ''}
      </button>
      <div id="adm-nav-list" className="adm-nav-list">
        {sections.map((s) => {
          const n = s.badge ? counts[s.badge] : 0;
          return (
            <Link key={s.href} href={s.queueHref ?? s.href} aria-current={s === current ? 'page' : undefined} className="adm-nav-link">
              <span>{s.label}</span>
              {n ? (
                <span style={{ fontSize: 11 }}>
                  <b>{n}</b>
                  <span style={srOnly}>{' à traiter'}</span>
                </span>
              ) : null}
            </Link>
          );
        })}
        {extraLinks.length > 0 && (
          <div className="adm-nav-extras">
            {extraLinks.map((l) => (
              <Link key={l.href} href={l.href} className="adm-nav-link">
                <span>{l.label}</span>
              </Link>
            ))}
          </div>
        )}
      </div>
    </nav>
  );
}

export default function StaffShell({
  eyebrow,
  title,
  navLabel,
  sections,
  extraLinks,
  children,
}: {
  eyebrow: string;
  title: string;
  navLabel: string;
  sections: readonly StaffSection[];
  extraLinks?: readonly StaffLink[];
  children: ReactNode;
}) {
  return (
    <div className="adm-shell">
      <aside className="adm-side">
        <div className="ep-eyebrow" style={{ marginBottom: 6 }}>
          {eyebrow}
        </div>
        <h1 className="ep-page-title" style={{ marginBottom: 16, fontSize: 28 }}>
          {title}
        </h1>
        <StaffNav label={navLabel} sections={sections} extraLinks={extraLinks} />
      </aside>
      <div className="adm-content">{children}</div>
    </div>
  );
}
