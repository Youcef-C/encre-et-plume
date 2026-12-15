'use client';

// AD-4: the 404 a revoked work or illustration (or a private illustration) answers the anonymous server
// render, so crawlers get the real 404. The API's session cookie is host-only: the Next server never sees it
// and cannot ask as the viewer. The browser does, with its own cookie (lib/api sends credentials): its
// creators and the staff get the page, read-only with the notice; everyone else the normal 404.
import { useEffect, useState, type ReactNode } from 'react';
import { useSession } from '../../lib/session';
import NotFound from '../../app/not-found';

export default function ViewerNotFound<T>({ id, load, render }: { id: string; load: (id: string) => Promise<T>; render: (data: T) => ReactNode }) {
  const { account, loading } = useSession();
  const accountId = account?.id;
  const [found, setFound] = useState<{ data: T } | 'none' | null>(null);

  useEffect(() => {
    if (loading) return;
    if (!accountId) {
      setFound('none');
      return;
    }
    let live = true;
    load(id).then(
      (data) => live && setFound({ data }),
      () => live && setFound('none'),
    );
    return () => {
      live = false;
    };
  }, [loading, accountId, id, load]);

  if (found === 'none') return <NotFound />;
  if (!found) return <div aria-busy="true" style={{ minHeight: 300 }} />;
  return <>{render(found.data)}</>;
}
