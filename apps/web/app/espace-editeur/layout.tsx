import EditorGate from '../../components/espace-editeur/EditorGate';
import StaffSpaceShell from '../../components/staff/StaffSpaceShell';

// F-24 F5: private surface, never indexed.
export const metadata = { robots: { index: false, follow: false } };

// Task 23: every page of the publisher space keeps the side panel (a verified publisher or an admin; an unverified
// publisher gets EditorGate's verification guard, without the panel).
export default function EditorSpaceLayout({ children }: { children: React.ReactNode }) {
  return (
    <EditorGate>
      <StaffSpaceShell space="editor">{children}</StaffSpaceShell>
    </EditorGate>
  );
}
