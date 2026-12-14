// MR-1 — the support page of a work (/soutenir/oeuvre/<slug>) or a creator (/soutenir/profil/<slug>).
// Thin server shell: validates the scope, hands the provider's ?paiement= (subscription) and ?don= (MR-3
// donation) returns to the client.
import { notFound } from 'next/navigation';
import SupportPageClient, { type SupportPageScope } from '../../../../components/soutien/SupportPageClient';

type Props = {
  params: Promise<{ scope: string; slug: string }>;
  searchParams: Promise<{ paiement?: string; don?: string }>;
};

export const metadata = { title: 'Soutenir', robots: { index: false, follow: true } };

export default async function SoutenirPage({ params, searchParams }: Props) {
  const { scope, slug } = await params;
  if (scope !== 'oeuvre' && scope !== 'profil') notFound();
  const { paiement, don } = await searchParams;
  return <SupportPageClient scope={scope as SupportPageScope} slug={slug} paiement={paiement} don={don} />;
}
