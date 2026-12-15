// Studio shell for every /projet/[slug]/* route: the dark Studio bar + tab row of the redesign, around
// one shared workspace fetch. useSearchParams (?tab=, ?ch=) needs a Suspense boundary.
import { Suspense } from 'react';
import StudioProject from '../../../components/studio/StudioProject';

export default function ProjetLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<div aria-busy="true" style={{ minHeight: 300 }} />}>
      <StudioProject>{children}</StudioProject>
    </Suspense>
  );
}
