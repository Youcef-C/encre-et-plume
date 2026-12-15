import { PersonConversations } from '../../../../../components/admin/MessageOversight';

// AD-11: one person's conversations (from the name search, an AD-6 user row or a profile report).
export default async function AdminPersonConversationsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PersonConversations id={id} />;
}
