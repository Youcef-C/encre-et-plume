'use client';

// /projet/[slug]/editeur/[pageId] is hosted by the `editeur/` LAYOUT, not the [pageId] page: App Router
// remounts a page whenever its dynamic param changes, which threw the whole editor away (skeleton
// flash) on every planche switch. A layout survives the param change, so EditorClient stays mounted and
// keeps the current planche on screen until the next one has loaded.
import { useParams, useSearchParams } from 'next/navigation';
import EditorClient from './EditorClient';

export default function EditorRoute() {
  const params = useParams<{ slug: string; pageId: string }>();
  const asset = useSearchParams().get('asset');
  if (!params?.slug || !params?.pageId) return null;
  return <EditorClient slug={params.slug} pageId={params.pageId} assetId={asset} />;
}
