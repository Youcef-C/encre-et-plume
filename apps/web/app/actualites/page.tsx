// PUB-8: « Actualités » feed. useSearchParams() needs a Suspense boundary at the route.
import { Suspense } from 'react';
import NewsFeedClient from '../../components/news/NewsFeedClient';

export const metadata = { title: 'Actualités' };

export default function ActualitesPage() {
  return (
    <Suspense fallback={<div style={{ minHeight: 'calc(100dvh - 60px)' }} />}>
      <NewsFeedClient />
    </Suspense>
  );
}
