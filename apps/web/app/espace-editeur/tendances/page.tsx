import TrendsClient from '../../../components/espace-editeur/TrendsClient';
import EditorGate from '../../../components/espace-editeur/EditorGate';

export const metadata = { title: 'Tendances', robots: { index: false, follow: false } };

// PE-5: rising genres and accelerating titles.
export default function TrendsPage() {
  return (
    <EditorGate>
      <TrendsClient />
    </EditorGate>
  );
}
