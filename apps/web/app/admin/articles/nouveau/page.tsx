import ArticleEditor from '../../../../components/admin/ArticleEditor';

// PE-6 « Rédiger l'article »: `?concours=` pre-links the new article to the contest it was started from.
export default async function NewArticlePage({ searchParams }: { searchParams: Promise<{ concours?: string }> }) {
  const { concours } = await searchParams;
  return <ArticleEditor contestId={concours} />;
}
