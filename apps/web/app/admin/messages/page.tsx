import { MessageOversight } from '../../../components/admin/MessageOversight';

// AD-11: the admin layout gates the section by role (admin + maintainer); the API enforces the same and logs every read.
export default function AdminMessagesPage() {
  return <MessageOversight />;
}
