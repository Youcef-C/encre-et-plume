import { PersonActionLog } from '../../../../components/admin/ActionLogAdmin';

export default async function AdminPersonJournalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PersonActionLog id={id} />;
}
