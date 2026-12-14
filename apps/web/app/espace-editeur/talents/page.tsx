import TalentRadarClient from '../../../components/espace-editeur/TalentRadarClient';
import EditorGate from '../../../components/espace-editeur/EditorGate';

export const metadata = { title: 'Radar de talents', robots: { index: false, follow: false } };

export default function TalentRadarPage() {
  return (
    <EditorGate>
      <TalentRadarClient />
    </EditorGate>
  );
}
