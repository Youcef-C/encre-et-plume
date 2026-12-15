import ContestsClient from '../../../components/espace-editeur/ContestsClient';
import EditorGate from '../../../components/espace-editeur/EditorGate';

export const metadata = { title: 'Concours', robots: { index: false, follow: false } };

// PE-6: the editor's contests and « Lancer un concours ».
export default function EditorContestsPage() {
  return (
    <EditorGate>
      <ContestsClient />
    </EditorGate>
  );
}
