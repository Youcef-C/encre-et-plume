import { OversightThread } from '../../../../components/admin/MessageOversight';
import { asMotive } from '../../../../lib/oversight';

// AD-11: one conversation, read-only (the API logs the read and its purpose before serving it).
export default async function AdminConversationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ motif?: string; signalement?: string }> }) {
  const [{ id }, { motif, signalement }] = await Promise.all([params, searchParams]);
  return <OversightThread id={id} motive={asMotive(motif)} reportId={signalement} />;
}
