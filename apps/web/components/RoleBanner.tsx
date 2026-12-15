'use client';

import { useSession } from '../lib/session';
import { useEffectiveRole } from '../lib/role';
import { CheckIcon } from './icons';
import Parts from './Parts';

export default function RoleBanner() {
  const { account } = useSession();
  const { effectiveRole } = useEffectiveRole();

  if (effectiveRole !== 'editor') return null;

  return (
    <div
      role="status"
      aria-label="Session édition"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '9px 28px',
        // The always-dark bar colour (--ink turned light in dark mode: light text on light). Painting
        // var(--bar) also puts the banner in the dark-card contrast scope (globals.css).
        background: 'var(--bar)',
        color: 'var(--bar-text)',
        fontSize: 13,
        fontWeight: 700,
        borderBottom: '2px solid var(--accent)',
      }}
    >
      <span>◆</span>
      <Parts items={['Session édition', 'Maison partenaire']} />
      {account?.verified === true && (
        <span
          aria-label="Compte vérifié"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            marginLeft: 8,
            background: 'var(--green)',
            color: '#fff',
            fontSize: 11,
            fontWeight: 700,
            border: '2px solid var(--bar-text)',
            borderRadius: 4,
            padding: '2px 8px',
          }}
        >
          <CheckIcon size={12} />
          compte vérifié
        </span>
      )}
    </div>
  );
}
