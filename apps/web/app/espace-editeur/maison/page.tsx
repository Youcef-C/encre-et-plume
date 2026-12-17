import PublisherHouseClient from '../../../components/espace-editeur/PublisherHouseClient';

export const metadata = { title: 'Ma maison', robots: { index: false, follow: false } };

// Task 35: the publisher's house settings (verified publishers; an admin is told they have none).
export default function PublisherHousePage() {
  return <PublisherHouseClient />;
}
