import { ActionLogPicker } from '../../../components/admin/ActionLogAdmin';

// AD-10: the admin layout gates the section by role (admin + maintainer); the API enforces the same.
export default function AdminJournalPage() {
  return <ActionLogPicker />;
}
