import StaffGate from '../../../components/StaffGate';
import UsersAdmin from '../../../components/admin/UsersAdmin';

// Role management is admin-only (the layout also lets maintainers in for the moderation sections).
export default function AdminUsersPage() {
  return (
    <StaffGate role="admin">
      <UsersAdmin />
    </StaffGate>
  );
}
