// MR-5 — « Revenus » › « Aperçu »: my share, my projects, the monthly series, tiers and recent activity.
import ApercuClient from '../../components/revenus/ApercuClient';

export const metadata = { title: 'Revenus', robots: { index: false, follow: false } };

export default function RevenusPage() {
  return <ApercuClient />;
}
