// P26 — « Reprendre la lecture »: everything the signed-in reader has started (the home's « Tout voir »).
import ReprendreClient from '../../components/accueil/ReprendreClient';

// F-24 F5: private surface — never indexed.
export const metadata = { title: 'Reprendre la lecture', robots: { index: false, follow: false } };

export default function ReprendrePage() {
  return <ReprendreClient />;
}
