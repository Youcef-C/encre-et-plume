'use client';

// AD-13: a signed-in person under a running suspension, or with a warning not yet acknowledged, sees the
// notice on every page, with the way to the detail and the appeal. Read once per account, re-read on change.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { SanctionDto } from '@encre-et-plume/shared';
import { getMySanctions } from '../lib/api';
import { useSession } from '../lib/session';
import { sanctionHeadline } from '../lib/sanctions';
import { SANCTIONS_CHANGED } from './sanctions/sanctionsEvents';

const needsNotice = (s: SanctionDto) => (s.level === 'suspension' && s.active) || (s.level === 'warning' && !s.acknowledgedAt && !s.liftedAt);

export default function SanctionBanner() {
  const { account } = useSession();
  const [items, setItems] = useState<SanctionDto[]>([]);
  const id = account?.id;

  useEffect(() => {
    if (!id) return setItems([]);
    let live = true;
    const load = () =>
      getMySanctions()
        .then((r) => live && setItems(r.items.filter(needsNotice)))
        .catch(() => live && setItems([])); // a notice is never worth an error screen
    void load();
    window.addEventListener(SANCTIONS_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener(SANCTIONS_CHANGED, load);
    };
  }, [id]);

  if (!items.length) return null;
  const top = items.find((s) => s.level === 'suspension') ?? items[0];
  return (
    <div role="status" aria-label="Sanction sur votre compte" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, padding: '9px 28px', background: 'var(--bar)', color: 'var(--bar-text)', fontSize: 13, fontWeight: 700, borderBottom: '2px solid var(--accent)' }}>
      <span>{sanctionHeadline(top)}</span>
      <Link href="/sanctions" style={{ color: 'inherit', textDecoration: 'underline', minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>
        Voir le détail{top.appeal ? '' : ' et faire appel'}
      </Link>
    </div>
  );
}
