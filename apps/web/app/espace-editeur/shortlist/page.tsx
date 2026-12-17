import TalentRadarClient from '../../../components/espace-editeur/TalentRadarClient';

export const metadata = { title: 'Shortlist', robots: { index: false, follow: false } };

export default function ShortlistPage() {
  return <TalentRadarClient view="shortlist" />;
}
