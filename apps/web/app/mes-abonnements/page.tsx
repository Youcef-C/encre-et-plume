// MR-4 — « Mes abonnements »: the signed-in supporter's monthly subscriptions (private, never indexed).
import MesAbonnementsClient from '../../components/abonnements/MesAbonnementsClient';

export const metadata = { title: 'Mes abonnements', robots: { index: false, follow: false } };

export default async function MesAbonnementsPage({ searchParams }: { searchParams: Promise<{ palier?: string }> }) {
  // ?palier=ok|annule: back from the page where the bank confirmed (or not) an upgrade's payment.
  const { palier } = await searchParams;
  return <MesAbonnementsClient palier={palier} />;
}
