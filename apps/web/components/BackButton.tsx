'use client';

// « ‹ Retour … » at the top of every detail page (owner 2026-12-14). It names the in-app page you came
// from and goes back to it through the browser history (scroll position and filters intact); arriving
// from outside (a shared link, a new tab), it leads to the page's parent instead.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { backLabel, previousPage } from '../lib/nav-history';

export default function BackButton({
  fallbackHref,
  fallbackLabel,
  className,
}: {
  fallbackHref: string;
  fallbackLabel: string;
  className?: string;
}) {
  const router = useRouter();
  // Server markup and the first client render show the fallback; the real origin is read after mount.
  const [prev, setPrev] = useState<string | null>(null);
  useEffect(() => setPrev(previousPage()), []);
  return (
    <Link
      href={prev ?? fallbackHref}
      className={className ? `ep-back ${className}` : 'ep-back'}
      onClick={(e) => {
        if (!prev || e.metaKey || e.ctrlKey || e.shiftKey) return; // a new-tab click opens the address
        e.preventDefault();
        router.back();
      }}
    >
      ‹ {prev ? backLabel(prev) : fallbackLabel}
    </Link>
  );
}
