// PUB-8: article page; the client component fetches, renders and handles the 404 state.
import ArticleClient from '../../../components/news/ArticleClient';

export const metadata = { title: 'Actualités' };

export default async function ArticlePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ArticleClient id={id} />;
}
