// Studio 1D « Atelier » — "/projet/[slug]/revision/[pageId]". Thin server shell; the Studio layout
// (StudioProject) owns the session gate + the workspace fetch, the Atelier draws one planche.
import Atelier from '../../../../../components/studio/Atelier';

export default async function AtelierPage({ params }: { params: Promise<{ slug: string; pageId: string }> }) {
  const { pageId } = await params;
  return <Atelier pageId={pageId} />;
}
