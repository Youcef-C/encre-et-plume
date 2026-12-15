import StaffGate from '../../../components/StaffGate';
import StatsAdmin from '../../../components/admin/StatsAdmin';

// AD-7: platform stats are admin-only (GET /admin/stats enforces the same).
export default function AdminStatsPage() {
  return (
    <StaffGate role="admin">
      <StatsAdmin />
    </StaffGate>
  );
}
