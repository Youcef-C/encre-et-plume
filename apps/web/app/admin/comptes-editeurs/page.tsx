import { Suspense } from 'react';
import EditorAccountsAdmin from '../../../components/admin/EditorAccountsAdmin';

export default function AdminEditorAccountsPage() {
  return (
    <Suspense>
      <EditorAccountsAdmin />
    </Suspense>
  );
}
