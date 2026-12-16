import { Suspense } from 'react';
import AdjustmentsView from '../../../../components/admin/finance/AdjustmentsView';

// Suspense: the table reads its state from the URL (useSearchParams).
export default function AdminFinanceAdjustmentsPage() {
  return (
    <Suspense fallback={<div aria-busy="true" style={{ minHeight: 300 }} />}>
      <AdjustmentsView />
    </Suspense>
  );
}
