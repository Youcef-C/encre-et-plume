import { OversightThread } from '../../../../components/admin/MessageOversight';

// AD-11: one conversation, read-only (the API logs the read before serving it).
export default async function AdminConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <OversightThread id={id} />;
}
