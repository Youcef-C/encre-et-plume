// MR-4 — « Mes abonnements »: the signed-in supporter's monthly subscriptions (private, never indexed).
import MesAbonnementsClient from '../../components/abonnements/MesAbonnementsClient';

export const metadata = { title: 'Mes abonnements', robots: { index: false, follow: false } };

export default function MesAbonnementsPage() {
  return <MesAbonnementsClient />;
}
