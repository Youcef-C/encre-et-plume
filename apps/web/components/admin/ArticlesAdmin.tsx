'use client';

// AD-8: « Actualités » section of the admin console: every article (drafts, scheduled, awaiting approval, published,
// unpublished) as an AD-1 table (search, sorts, filters, pages; staff also export). Writing and the lifecycle actions
// live in ArticleEditor. A publisher (`editor`) gets the same table over their own articles, without export.
import Link from 'next/link';
import { ARTICLE_ADMIN_STATUSES, NEWS_CATEGORIES, type AdminArticleItem } from '@encre-et-plume/shared';
import { ARTICLE_STATUS_LABEL, NEWS_CATEGORY_LABEL } from '../../lib/news';
import { fmtDateTime } from '../../lib/sanctions';
import AdminTable, { type AdminColumn, type AdminFilter } from './table/AdminTable';

const FILTERS: AdminFilter[] = [
  { key: 'status', label: 'Statut', kind: 'multi', options: ARTICLE_ADMIN_STATUSES.map((v) => ({ value: v, label: ARTICLE_STATUS_LABEL[v] })) },
  { key: 'category', label: 'Catégorie', kind: 'multi', options: NEWS_CATEGORIES.map((v) => ({ value: v, label: NEWS_CATEGORY_LABEL[v] })) },
  { key: 'created', label: 'Création', kind: 'daterange' },
  { key: 'published', label: 'Publication', kind: 'daterange' },
];

/** `editor`: the verified editor's own articles under /espace-editeur (the API scopes the list to them, and refuses the export). */
export default function ArticlesAdmin({ mode = 'staff' }: { mode?: 'staff' | 'editor' }) {
  const editor = mode === 'editor';
  const base = editor ? '/espace-editeur/actualites' : '/admin/articles';

  const columns: AdminColumn<AdminArticleItem>[] = [
    { key: 'title', label: 'Titre', sortable: true, render: (a) => <span style={{ overflowWrap: 'anywhere' }}>{a.title}</span> },
    {
      key: 'status',
      label: 'Statut',
      sortable: true,
      render: (a) => (
        <>
          <b>{ARTICLE_STATUS_LABEL[a.status]}</b>
          {a.rejected && <b style={{ color: 'var(--red-text)', marginLeft: 8 }}>Refusé</b>}
        </>
      ),
    },
    { key: 'category', label: 'Catégorie', sortable: true, render: (a) => NEWS_CATEGORY_LABEL[a.category] },
    ...(editor ? [] : [{ key: 'author', label: 'Auteur', sortable: true, render: (a: AdminArticleItem) => a.author?.displayName ?? 'Compte supprimé' }]),
    {
      key: 'publishedAt',
      label: 'Date',
      sortable: true,
      render: (a) => (a.status === 'scheduled' && a.scheduledAt ? `Le ${fmtDateTime(a.scheduledAt)}` : fmtDateTime(a.publishedAt ?? a.updatedAt)),
    },
    { key: 'updatedAt', label: 'Modifié', sortable: true, render: (a) => fmtDateTime(a.updatedAt) },
  ];

  return (
    <section aria-labelledby="admin-articles-title">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <h2 id="admin-articles-title" className="ep-page-title" style={{ fontSize: 28, margin: 0 }}>
          Actualités
        </h2>
        <Link href={editor ? '/espace-editeur/concours' : `${base}/nouveau`} className="ep-btn-primary" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, padding: '0 18px', textDecoration: 'none' }}>
          {editor ? 'Choisir un concours' : '＋ Nouvel article'}
        </Link>
      </div>
      <AdminTable<AdminArticleItem>
        path="/admin/articles"
        title="Articles"
        countLabel={(n) => (n === 1 ? '1 article' : `${n} articles`)}
        columns={columns}
        filters={FILTERS}
        searchPlaceholder="Rechercher un article"
        empty="Aucun article"
        rowHref={(a) => `${base}/${a.id}`}
        canExport={!editor}
        // Task 23: the publisher space is the viewer's own articles (a publisher only ever gets theirs; an admin there too).
        fixed={editor ? { mine: 'true' } : undefined}
      />
    </section>
  );
}
