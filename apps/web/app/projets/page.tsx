// CS-12 — "Mes projets" dashboard. Thin server shell around the auth-gated client (pattern:
// mes-candidatures / invitations). The site bar's « Studio » entry links here; the Studio bar is on top.
import { Suspense } from 'react';
import ProjetsClient from '../../components/projets/ProjetsClient';
import StudioBar from '../../components/studio/StudioBar';

// F-24 F5: private surface — never indexed.
export const metadata = { title: 'Mes projets', robots: { index: false, follow: false } };

export default function ProjetsPage() {
  // useSearchParams needs a Suspense boundary in the App Router.
  return (
    <div className="ep-studio">
      <StudioBar kind="projects" />
      <Suspense fallback={<div aria-busy="true" style={{ minHeight: 300 }} />}>
        <ProjetsClient />
      </Suspense>
    </div>
  );
}
