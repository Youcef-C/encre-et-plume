import type { Metadata } from 'next';
import StaffGate from '../../components/StaffGate';

// F-24 F5 — private surface: nothing under /admin may be indexed. The metadata lives in the layout
// because the page below is a client component (or there are several pages sharing the rule);
// robots.txt disallows the same prefix.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <StaffGate role="admin">{children}</StaffGate>;
}
