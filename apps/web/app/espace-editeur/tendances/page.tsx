import { Suspense } from 'react';
import TrendsClient from '../../../components/espace-editeur/TrendsClient';

export const metadata = { title: 'Tendances', robots: { index: false, follow: false } };

// PE-5: rising genres and accelerating titles. Task 36: the period and filters live in the URL, which needs a Suspense boundary.
export default function TrendsPage() {
  return (
    <Suspense>
      <TrendsClient />
    </Suspense>
  );
}
