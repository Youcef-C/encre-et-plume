import TalentRadarClient from '../../../components/espace-editeur/TalentRadarClient';
import EditorGate from '../../../components/espace-editeur/EditorGate';

export const metadata = { title: 'Shortlist', robots: { index: false, follow: false } };

export default function ShortlistPage() {
  return (
    <EditorGate>
      <TalentRadarClient view="shortlist" />
    </EditorGate>
  );
}
