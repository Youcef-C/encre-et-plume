import UserFinanceView from '../../../../../components/admin/finance/UserFinanceView';

export default async function AdminFinancePersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <UserFinanceView id={id} />;
}
