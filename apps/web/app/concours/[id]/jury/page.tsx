import ContestDetailClient from '../../../../components/espace-editeur/ContestDetailClient';

export const metadata = { title: 'Jury du concours', robots: { index: false, follow: false } };

// AD-9: the judging view for anyone appointed to this contest's jury (any role). The API answers 404 to everyone else.
export default async function ContestJuryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ContestDetailClient id={id} scope="jury" />;
}
