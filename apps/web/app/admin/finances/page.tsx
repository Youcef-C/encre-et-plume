import { Suspense } from 'react';
import TransactionsView from '../../../components/admin/finance/TransactionsView';

// AD-12 « Finances » › « Transactions ». Suspense: the view reads the `?userId=` filter (useSearchParams).
export default function AdminFinanceTransactionsPage() {
  return (
    <Suspense fallback={<div aria-busy="true" style={{ minHeight: 300 }} />}>
      <TransactionsView />
    </Suspense>
  );
}
