import ArticleEditor from '../../../../components/admin/ArticleEditor';
import EditorGate from '../../../../components/espace-editeur/EditorGate';

export const metadata = { title: 'Nouvel article', robots: { index: false, follow: false } };

export default async function EditorNewArticlePage({ searchParams }: { searchParams: Promise<{ concours?: string }> }) {
  const { concours } = await searchParams;
  return (
    <EditorGate>
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '40px 20px 60px' }}>
        <ArticleEditor mode="editor" contestId={concours} />
      </div>
    </EditorGate>
  );
}
