// MR-6 — « Revenus » › « Versements »: the creator's balance, payout method and payouts (private, never indexed).
import VersementsClient from '../../../components/revenus/VersementsClient';

export const metadata = { title: 'Versements', robots: { index: false, follow: false } };

export default function RevenusVersementsPage() {
  return <VersementsClient />;
}
