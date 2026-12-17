'use client';

// Task 25: while an admin views the site as someone (/auth/me's `viewAs`), every page says so, under the header, with
// the way out. « Quitter » ends the mode and goes back to the person's page in the back office.
import { usePathname } from 'next/navigation';
import { useSession } from '../lib/session';
import { stopViewAs } from '../lib/api';
import { showNotice } from '../lib/toastBus';
import { hidesSiteChrome } from '../lib/studio';
import Link from 'next/link';

const HEADER_H = 60; // .ep-header

/** Ends the mode, then a full reload to `path` as the admin's own session. On a refusal the mode stays (and says so). */
async function leaveTo(path: string): Promise<void> {
  try {
    await stopViewAs();
  } catch {
    showNotice('Impossible de quitter pour le moment, réessayez.');
    return;
  }
  window.location.assign(path);
}

/** Task 25 fix 1 (AD-11): what the message surfaces show in the mode instead of the person's private messages. The link
 *  leaves the mode first (the back office is the admin's, not the viewed account's). */
export function PrivateMessagesNotice() {
  return (
    <p role="status" style={{ margin: 0, padding: '14px 13px', fontSize: 13, lineHeight: 1.5 }}>
      Messages privés : utilisez la{' '}
      <Link
        href="/admin/messages"
        onClick={(e) => {
          e.preventDefault(); // Link skips its own navigation then
          void leaveTo('/admin/messages');
        }}
        style={{ color: 'inherit', fontWeight: 700, textDecoration: 'underline' }}
      >
        Surveillance des messages
      </Link>
      .
    </p>
  );
}

export default function ViewAsBanner() {
  const { account } = useSession();
  const pathname = usePathname();
  if (!account?.viewAs) return null;

  const quit = () => leaveTo(`/admin/utilisateurs/${account.id}`);

  // Pinned under the sticky site header; the Studio and the reader have their own sticky bar, so there it stays in flow.
  const pinned = !hidesSiteChrome(pathname);
  return (
    <div
      role="status"
      style={{
        ...(pinned ? { position: 'sticky' as const, top: HEADER_H, zIndex: 29 } : null),
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 10,
        padding: '4px 28px',
        background: 'var(--bar)',
        color: 'var(--bar-text)',
        fontSize: 13,
        fontWeight: 700,
        borderBottom: '2px solid var(--accent)',
      }}
    >
      <span>Vous naviguez en tant que {account.displayName}, en lecture seule.</span>
      <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={() => void quit()} style={{ minHeight: 44, padding: '0 14px' }}>
        Quitter
      </button>
    </div>
  );
}
