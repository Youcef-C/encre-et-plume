import EspaceEditeurClient from '../../components/espace-editeur/EspaceEditeurClient';

// F-24 F5: private surface — never indexed.
export const metadata = { robots: { index: false, follow: false } };

// P22 — the screen lives in the client component (session, messaging, live catalogue data).
export default function EspaceEditeurPage() {
  return <EspaceEditeurClient />;
}
