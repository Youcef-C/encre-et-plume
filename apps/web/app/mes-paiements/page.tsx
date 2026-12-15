// MR-7 — « Mes paiements »: the signed-in payer's payments, receipts and refund requests (private, never indexed).
import MesPaiementsClient from '../../components/paiements/MesPaiementsClient';

export const metadata = { title: 'Mes paiements', robots: { index: false, follow: false } };

export default function MesPaiementsPage() {
  return <MesPaiementsClient />;
}
