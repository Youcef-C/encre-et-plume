// DR-15 — « Calendrier » release calendar. Not drawn in the redesign: built with the shared tokens and the
// nearest redesign patterns (see components/calendrier/CalendrierClient.tsx for the induced deviations).
import CalendrierClient from '../../components/calendrier/CalendrierClient';

export const metadata = { title: 'Calendrier' };

export default function CalendrierPage() {
  return <CalendrierClient />;
}
