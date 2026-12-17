import ContestsClient from '../../../components/espace-editeur/ContestsClient';

export const metadata = { title: 'Concours', robots: { index: false, follow: false } };

// PE-6: the editor's contests and « Lancer un concours ».
export default function EditorContestsPage() {
  return <ContestsClient />;
}
