import ContestDetailClient from '../../../../components/espace-editeur/ContestDetailClient';
import EditorGate from '../../../../components/espace-editeur/EditorGate';

export const metadata = { title: 'Concours', robots: { index: false, follow: false } };

export default async function EditorContestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <EditorGate>
      <ContestDetailClient id={id} />
    </EditorGate>
  );
}
