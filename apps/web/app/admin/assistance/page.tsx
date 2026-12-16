import { Suspense } from 'react';
import SupportAdmin from '../../../components/admin/SupportAdmin';

export default function AdminSupportPage() {
  return (
    <Suspense>
      <SupportAdmin />
    </Suspense>
  );
}
