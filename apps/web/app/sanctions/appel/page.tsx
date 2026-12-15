import type { Metadata } from 'next';
import AppealLinkClient from '../../../components/sanctions/AppealLinkClient';

// The link carries a credential: never indexed, never sent as a referrer.
export const metadata: Metadata = { title: "Faire appel d'une sanction", robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default function AppealPage() {
  return <AppealLinkClient />;
}
