import EspaceEditeurClient from '../../components/espace-editeur/EspaceEditeurClient';
import EditorGate from '../../components/espace-editeur/EditorGate';

// F-24 F5: private surface — never indexed.
export const metadata = { robots: { index: false, follow: false } };

// P22 — the screen lives in the client component (session, messaging, live catalogue data).
export default function EspaceEditeurPage() {
  return (
    <EditorGate>
      <EspaceEditeurClient />
    </EditorGate>
  );
}
