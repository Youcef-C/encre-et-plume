import { Suspense } from 'react';
import PayoutsView from '../../../../components/admin/finance/PayoutsView';

// Suspense: the view reads `?vue=` (useSearchParams).
export default function AdminFinancePayoutsPage() {
  return (
    <Suspense fallback={<div aria-busy="true" style={{ minHeight: 300 }} />}>
      <PayoutsView />
    </Suspense>
  );
}
