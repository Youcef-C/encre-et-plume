import StaffGate from '../../../components/StaffGate';
import FinanceNav from '../../../components/admin/finance/FinanceNav';

// AD-12 « Finances »: admin only (the rédaction staff never sees financial data); the API enforces the same on
// every /admin/finance route, the role re-read from the database.
export default function AdminFinanceLayout({ children }: { children: React.ReactNode }) {
  return (
    <StaffGate role="admin">
      <section aria-labelledby="admin-finance-title">
        <h2 id="admin-finance-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 10 }}>
          Finances
        </h2>
        <FinanceNav />
        {children}
      </section>
    </StaffGate>
  );
}
