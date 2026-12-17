import { Suspense } from 'react';
import StaffGate from '../../../components/StaffGate';
import StatsAdmin from '../../../components/admin/StatsAdmin';

// AD-7: platform stats are admin-only (GET /admin/stats enforces the same). Task 36: the period and filters live in the
// URL, which needs a Suspense boundary.
export default function AdminStatsPage() {
  return (
    <StaffGate role="admin">
      <Suspense>
        <StatsAdmin />
      </Suspense>
    </StaffGate>
  );
}
