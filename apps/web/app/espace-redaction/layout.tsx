import StaffGate from '../../components/StaffGate';
import StaffSpaceShell from '../../components/staff/StaffSpaceShell';

// F-24 F5: private surface, never indexed.
export const metadata = { title: 'Modération', robots: { index: false, follow: false } };

// Task 23: the moderation space's panel (its desk, then the /admin sections a maintainer may open). An admin passes too.
export default function ModerationLayout({ children }: { children: React.ReactNode }) {
  return (
    <StaffGate role="maintainer">
      <StaffSpaceShell space="moderation">{children}</StaffSpaceShell>
    </StaffGate>
  );
}
