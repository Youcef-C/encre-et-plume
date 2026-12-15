'use client';

import { useParams } from 'next/navigation';
import { getWork } from '../../../lib/api';
import OeuvreClient from '../../../components/oeuvre/OeuvreClient';
import ViewerNotFound from '../../../components/moderation/ViewerNotFound';

/** AD-4: a revoked work 404s for the public; its creators and the staff still open it, from the browser. */
export default function OeuvreNotFound() {
  const { slug } = useParams<{ slug: string }>();
  return <ViewerNotFound id={slug} load={getWork} render={(work) => <OeuvreClient slug={slug} initialWork={work} />} />;
}
