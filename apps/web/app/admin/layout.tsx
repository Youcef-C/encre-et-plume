import type { Metadata } from 'next';
import StaffGate from '../../components/StaffGate';
import StaffSpaceShell from '../../components/staff/StaffSpaceShell';

// F-24 F5 — private surface: nothing under /admin may be indexed. The metadata lives in the layout
// because the page below is a client component (or there are several pages sharing the rule);
// robots.txt disallows the same prefix.
export const metadata: Metadata = { title: 'Administration et modération', robots: { index: false, follow: false } };

// Task 23: the shared staff panel; a maintainer gets the moderation one (the same as /espace-redaction).
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <StaffGate role={['admin', 'maintainer']}>
      <StaffSpaceShell space="admin">{children}</StaffSpaceShell>
    </StaffGate>
  );
}
