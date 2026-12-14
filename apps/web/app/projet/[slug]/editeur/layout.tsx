// The editor lives in this layout so it is NOT remounted when only the planche id changes (see
// components/editeur/EditorRoute.tsx). The [pageId] page renders nothing.
import { Suspense } from 'react';
import EditorRoute from '../../../../components/editeur/EditorRoute';

export default function EditeurLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Suspense fallback={null}>
        <EditorRoute />
      </Suspense>
      {children}
    </>
  );
}
