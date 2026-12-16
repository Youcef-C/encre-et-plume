import type { Metadata } from 'next';
import StaffGate from '../../components/StaffGate';
import './admin-shell.css';
import AdminNav from '../../components/admin/AdminNav';

// F-24 F5 — private surface: nothing under /admin may be indexed. The metadata lives in the layout
// because the page below is a client component (or there are several pages sharing the rule);
// robots.txt disallows the same prefix.
export const metadata: Metadata = { title: 'Administration et modération', robots: { index: false, follow: false } };

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <StaffGate role={['admin', 'maintainer']}>
      <div className="adm-shell">
        <aside className="adm-side">
          <div className="ep-eyebrow" style={{ marginBottom: 6 }}>
            Administration
          </div>
          <h1 className="ep-page-title" style={{ marginBottom: 16, fontSize: 28 }}>
            Administration &amp; modération
          </h1>
          <AdminNav />
        </aside>
        <div className="adm-content">{children}</div>
      </div>
    </StaffGate>
  );
}
