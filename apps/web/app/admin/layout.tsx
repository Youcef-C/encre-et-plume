import type { Metadata } from 'next';
import StaffGate from '../../components/StaffGate';
import AdminNav from '../../components/admin/AdminNav';

// F-24 F5 — private surface: nothing under /admin may be indexed. The metadata lives in the layout
// because the page below is a client component (or there are several pages sharing the rule);
// robots.txt disallows the same prefix.
export const metadata: Metadata = { title: 'Administration et modération', robots: { index: false, follow: false } };

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <StaffGate role={['admin', 'maintainer']}>
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '40px 20px 60px' }}>
        <div className="ep-eyebrow" style={{ marginBottom: 6 }}>
          Administration
        </div>
        <h1 className="ep-page-title" style={{ marginBottom: 20 }}>
          Administration &amp; modération
        </h1>
        <AdminNav />
        {children}
      </div>
    </StaffGate>
  );
}
