import type { Metadata } from 'next';
import SanctionsClient from '../../components/sanctions/SanctionsClient';

export const metadata: Metadata = { title: 'Sanctions de mon compte', robots: { index: false, follow: false } };

export default function SanctionsPage() {
  return <SanctionsClient />;
}
