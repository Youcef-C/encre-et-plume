import ArticleEditor from '../../../../components/admin/ArticleEditor';

export const metadata = { title: 'Nouvel article', robots: { index: false, follow: false } };

export default async function EditorNewArticlePage({ searchParams }: { searchParams: Promise<{ concours?: string }> }) {
  const { concours } = await searchParams;
  return <ArticleEditor mode="editor" contestId={concours} />;
}
