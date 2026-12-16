import { Suspense } from 'react';
import StaffGate from '../../../components/StaffGate';
import UsersAdmin from '../../../components/admin/UsersAdmin';

// Role management is admin-only (the layout also lets maintainers in for the moderation sections).
// The table keeps its state in the URL, which needs a Suspense boundary.
export default function AdminUsersPage() {
  return (
    <StaffGate role="admin">
      <Suspense>
        <UsersAdmin />
      </Suspense>
    </StaffGate>
  );
}
