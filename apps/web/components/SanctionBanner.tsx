'use client';

// AD-13: a signed-in person under a running suspension, or with a warning not yet acknowledged, sees the notice
// on every page, with the way to the detail and the appeal. The data rides on /auth/me (`sanctionNotice`): no
// extra request per page; the session refresh after an acknowledgement or an appeal updates it.
import Link from 'next/link';
import { useSession } from '../lib/session';
import { noticeHeadline } from '../lib/sanctions';

export default function SanctionBanner() {
  const notice = useSession().account?.sanctionNotice;
  if (!notice) return null;
  return (
    <div role="status" aria-label="Sanction sur votre compte" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, padding: '9px 28px', background: 'var(--bar)', color: 'var(--bar-text)', fontSize: 13, fontWeight: 700, borderBottom: '2px solid var(--accent)' }}>
      <span>{noticeHeadline(notice)}</span>
      <Link href="/sanctions" style={{ color: 'inherit', textDecoration: 'underline', minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>
        Voir le détail{notice.appealed ? '' : ' et faire appel'}
      </Link>
    </div>
  );
}
