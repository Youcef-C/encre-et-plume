// MR-1 — the support page of a work (/soutenir/oeuvre/<slug>) or a creator (/soutenir/profil/<slug>).
// Thin server shell: validates the scope, hands the provider's ?paiement= return to the client.
import { notFound } from 'next/navigation';
import SupportPageClient, { type SupportPageScope } from '../../../../components/soutien/SupportPageClient';

type Props = {
  params: Promise<{ scope: string; slug: string }>;
  searchParams: Promise<{ paiement?: string }>;
};

export const metadata = { title: 'Soutenir', robots: { index: false, follow: true } };

export default async function SoutenirPage({ params, searchParams }: Props) {
  const { scope, slug } = await params;
  if (scope !== 'oeuvre' && scope !== 'profil') notFound();
  const { paiement } = await searchParams;
  return <SupportPageClient scope={scope as SupportPageScope} slug={slug} paiement={paiement} />;
}
