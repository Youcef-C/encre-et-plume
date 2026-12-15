'use client';

import { useParams } from 'next/navigation';
import { getIllustration } from '../../../lib/api';
import IllustrationClient from '../../../components/illustration/IllustrationClient';
import ViewerNotFound from '../../../components/moderation/ViewerNotFound';

/** AD-4: a revoked (or private) illustration 404s for the public; its artist and the staff still open it, from the browser. */
export default function IllustrationNotFound() {
  const { id } = useParams<{ id: string }>();
  return <ViewerNotFound id={id} load={getIllustration} render={(detail) => <IllustrationClient id={id} initialIllustration={detail} />} />;
}
