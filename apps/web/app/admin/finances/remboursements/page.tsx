import { Suspense } from 'react';
import RefundRequestsView from '../../../../components/admin/finance/RefundRequestsView';

// Suspense: the table reads its state from the URL (useSearchParams).
export default function AdminFinanceRefundsPage() {
  return (
    <Suspense fallback={<div aria-busy="true" style={{ minHeight: 300 }} />}>
      <RefundRequestsView />
    </Suspense>
  );
}
