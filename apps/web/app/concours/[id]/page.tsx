// PUB-7: contest detail, participation and entries; the client component fetches and handles 404.
import ContestClient from '../../../components/concours/ContestClient';

export const metadata = { title: 'Concours' };

export default async function ConcoursDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ContestClient id={id} />;
}
