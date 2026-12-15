// MR-1 — « paiement simulé », the fake provider's checkout (no payment key configured). Never indexed.
import SimulatedCheckout from '../../../components/soutien/SimulatedCheckout';

type Props = {
  searchParams: Promise<{ session?: string; montant?: string; libelle?: string; ok?: string; annule?: string; frequence?: string }>;
};

export const metadata = { title: 'Paiement simulé', robots: { index: false, follow: false } };

export default async function PaiementSimulePage({ searchParams }: Props) {
  return <SimulatedCheckout {...await searchParams} />;
}
