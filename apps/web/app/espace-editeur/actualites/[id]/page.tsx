import ArticleEditor from '../../../../components/admin/ArticleEditor';

export const metadata = { title: "Modifier l'article", robots: { index: false, follow: false } };

export default async function EditorArticlePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ArticleEditor mode="editor" id={id} />;
}
