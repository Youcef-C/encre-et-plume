import TrendsClient from '../../../components/espace-editeur/TrendsClient';

export const metadata = { title: 'Tendances', robots: { index: false, follow: false } };

// PE-5: rising genres and accelerating titles.
export default function TrendsPage() {
  return <TrendsClient />;
}
