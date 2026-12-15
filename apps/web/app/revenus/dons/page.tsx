// MR-3 — « Revenus » › « Dons »: the donations a creator received (private, never indexed).
import DonsClient from '../../../components/revenus/DonsClient';

export const metadata = { title: 'Dons', robots: { index: false, follow: false } };

export default function RevenusDonsPage() {
  return <DonsClient />;
}
