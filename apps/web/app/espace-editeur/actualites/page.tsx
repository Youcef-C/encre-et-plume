import ArticlesAdmin from '../../../components/admin/ArticlesAdmin';
import EditorGate from '../../../components/espace-editeur/EditorGate';

export const metadata = { title: 'Actualités', robots: { index: false, follow: false } };

// AD-8: the verified editor's own contest articles (the API lists only theirs).
export default function EditorArticlesPage() {
  return (
    <EditorGate>
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '40px 20px 60px' }}>
        <ArticlesAdmin mode="editor" />
      </div>
    </EditorGate>
  );
}
