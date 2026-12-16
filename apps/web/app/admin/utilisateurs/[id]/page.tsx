import StaffGate from '../../../../components/StaffGate';
import UserDetailAdmin from '../../../../components/admin/UserDetailAdmin';

// Admin-only, like the list (the left menu layout comes from app/admin/layout.tsx).
export default async function AdminUserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <StaffGate role="admin">
      <UserDetailAdmin id={id} />
    </StaffGate>
  );
}
