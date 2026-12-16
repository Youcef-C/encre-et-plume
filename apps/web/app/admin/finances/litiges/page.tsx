import { Suspense } from 'react';
import DisputesView from '../../../../components/admin/finance/DisputesView';

// Suspense: the table reads its state from the URL (useSearchParams).
export default function AdminFinanceDisputesPage() {
  return (
    <Suspense fallback={<div aria-busy="true" style={{ minHeight: 300 }} />}>
      <DisputesView />
    </Suspense>
  );
}
