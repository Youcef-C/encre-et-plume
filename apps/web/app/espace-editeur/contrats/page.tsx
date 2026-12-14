import ContractsClient from '../../../components/contrats/ContractsClient';
import EditorGate from '../../../components/espace-editeur/EditorGate';

export const metadata = { title: 'Contrats proposés', robots: { index: false, follow: false } };

// PE-4: the editor's contract proposals and their status.
export default function EditorContractsPage() {
  return (
    <EditorGate>
      <ContractsClient side="editor" />
    </EditorGate>
  );
}
