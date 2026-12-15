import ContestDetailClient from '../../../../components/espace-editeur/ContestDetailClient';

export default async function AdminContestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ContestDetailClient id={id} scope="admin" />;
}
