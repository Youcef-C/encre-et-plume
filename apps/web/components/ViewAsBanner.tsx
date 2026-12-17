'use client';

// Task 25: while an admin views the site as someone (/auth/me's `viewAs`), every page says so, under the header, with
// the way out. « Quitter » ends the mode and goes back to the person's page in the back office.
import { usePathname } from 'next/navigation';
import { useSession } from '../lib/session';
import { stopViewAs } from '../lib/api';
import { showNotice } from '../lib/toastBus';
import { hidesSiteChrome } from '../lib/studio';

const HEADER_H = 60; // .ep-header

export default function ViewAsBanner() {
  const { account } = useSession();
  const pathname = usePathname();
  if (!account?.viewAs) return null;

  const quit = async () => {
    try {
      await stopViewAs();
    } catch {
      showNotice('Impossible de quitter pour le moment, réessayez.');
      return;
    }
    window.location.assign(`/admin/utilisateurs/${account.id}`); // a full reload: the admin's own session again
  };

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
