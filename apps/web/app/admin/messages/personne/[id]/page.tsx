import { PersonConversations, asMotive } from '../../../../../components/admin/MessageOversight';

// AD-11: one person's conversations (from the name search, an AD-6 user row or a profile report). The purpose of the
// read travels in the URL (?motif=&signalement=); without a motive the page asks for one before reading.
export default async function AdminPersonConversationsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ motif?: string; signalement?: string }> }) {
  const [{ id }, { motif, signalement }] = await Promise.all([params, searchParams]);
  return <PersonConversations id={id} motive={asMotive(motif)} reportId={signalement} />;
}
