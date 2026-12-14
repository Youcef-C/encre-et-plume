import ArticleEditor from '../../../../components/admin/ArticleEditor';
import EditorGate from '../../../../components/espace-editeur/EditorGate';

export const metadata = { title: "Modifier l'article", robots: { index: false, follow: false } };

export default async function EditorArticlePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <EditorGate>
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '40px 20px 60px' }}>
        <ArticleEditor mode="editor" id={id} />
      </div>
    </EditorGate>
  );
}
