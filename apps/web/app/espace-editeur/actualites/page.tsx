import ArticlesAdmin from '../../../components/admin/ArticlesAdmin';

export const metadata = { title: 'Actualités', robots: { index: false, follow: false } };

// AD-8: the verified editor's own contest articles (the API lists only theirs).
export default function EditorArticlesPage() {
  return <ArticlesAdmin mode="editor" />;
}
