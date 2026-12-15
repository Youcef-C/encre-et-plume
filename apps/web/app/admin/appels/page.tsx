import AppealsAdmin from '../../../components/admin/AppealsAdmin';

// AD-13: the admin layout gates the section by role (admin + maintainer); the API enforces the ban-appeal split.
export default function AdminAppealsPage() {
  return <AppealsAdmin />;
}
