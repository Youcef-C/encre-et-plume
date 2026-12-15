'use client';

// AD-12: the « Finances » sub-views, with the queue counts (« Remboursements 3 ») refreshed after each decision.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { FinanceCounts } from '@encre-et-plume/shared';
import { getFinanceCounts } from '../../../lib/api';
import { FINANCE_CHANGED } from './shared';

const VIEWS: { href: string; label: string; badge?: keyof FinanceCounts; badgeLabel?: string }[] = [
  { href: '/admin/finances', label: 'Transactions' },
  { href: '/admin/finances/utilisateurs', label: 'Par personne' },
  { href: '/admin/finances/remboursements', label: 'Remboursements', badge: 'refundRequests', badgeLabel: 'en attente' },
  { href: '/admin/finances/litiges', label: 'Litiges', badge: 'disputes', badgeLabel: 'en cours' },
  { href: '/admin/finances/versements', label: 'Versements' },
  { href: '/admin/finances/ajustements', label: 'Ajustements' },
];

export default function FinanceNav() {
  const pathname = usePathname();
  const [counts, setCounts] = useState<FinanceCounts | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => getFinanceCounts().then((c) => live && setCounts(c)).catch(() => {});
    void load();
    window.addEventListener(FINANCE_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener(FINANCE_CHANGED, load);
    };
  }, [pathname]);
  return (
    <nav aria-label="Finances" className="ep-rev-tabs" style={{ flexWrap: 'wrap', gap: '0 16px', marginBottom: 20 }}>
      {VIEWS.map((v) => {
        const active = v.href === '/admin/finances' ? pathname === v.href : pathname === v.href || pathname.startsWith(`${v.href}/`);
        const n = v.badge && counts ? counts[v.badge] : 0;
        return (
          <Link key={v.href} href={v.href} aria-current={active ? 'page' : undefined} className="ep-rev-tab">
            {v.label}
            {n ? (
              <span style={{ marginLeft: 6, fontSize: 12 }}>
                <b>{n}</b>
                <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>{` ${v.badgeLabel}`}</span>
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
