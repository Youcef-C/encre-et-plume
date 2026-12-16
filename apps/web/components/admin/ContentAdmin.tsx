'use client';

// AD-4: « Contenus » section of the admin console. Published works or illustrations with their moderation
// state, on the shared admin table (AD-1): the type is a URL key, « Statut » a multi filter, « Révoquer » /
// « Rétablir » per row run the same flow as the content pages, « Masquer » / « Rétablir » act on a selection.
// The API is the authority (RolesGuard): a stale action answers 409 and the list refreshes.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  CONTENT_MOTIF_MAX,
  CONTENT_TYPES,
  CONTENT_VISIBILITY_LABEL,
  type AdminContentItem,
  type ContentBulkStatus,
  type ContentType,
} from '@encre-et-plume/shared';
import { adminBulk } from '../../lib/api';
import { coverStyle } from '../../lib/cover';
import Parts from '../Parts';
import Toast from '../Toast';
import { MenuItem } from '../OverflowMenu';
import { useContentModeration } from '../moderation/ContentModeration';
import AdminTable, { type AdminColumn, type AdminFilter } from './table/AdminTable';
import BulkDialog from './table/BulkDialog';

const TOAST_MS = 4000;
const fmt = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const TYPE_LABEL: Record<ContentType, string> = { work: 'Œuvres', illustration: 'Illustrations' };

function State({ item }: { item: AdminContentItem }) {
  if (item.state === 'masque') {
    return (
      <div style={{ overflowWrap: 'anywhere' }}>
        <b style={{ color: 'var(--red-text)' }}>{CONTENT_VISIBILITY_LABEL.masque}</b>
        {item.moderation?.motif && <div style={{ color: 'var(--muted)', fontSize: 12 }}>{`Motif : ${item.moderation.motif}`}</div>}
      </div>
    );
  }
  if (item.state === 'signale') {
    const n = item.openReports;
    return <Parts items={[CONTENT_VISIBILITY_LABEL.signale, `${n} ${n > 1 ? 'signalements ouverts' : 'signalement ouvert'}`]} />;
  }
  return <span style={{ color: 'var(--muted)' }}>{CONTENT_VISIBILITY_LABEL.visible}</span>;
}

const FILTERS: AdminFilter[] = [
  { key: 'visibility', label: 'Statut', kind: 'multi', options: (['visible', 'signale', 'masque'] as const).map((v) => ({ value: v, label: CONTENT_VISIBILITY_LABEL[v] })) },
];

export default function ContentAdmin() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const type: ContentType = sp.get('type') === 'illustration' ? 'illustration' : 'work';
  const [refresh, setRefresh] = useState(0);
  const [bulk, setBulk] = useState<{ status: ContentBulkStatus; rows: AdminContentItem[]; done: () => void } | null>(null);
  // The row may leave the current filter: refetch rather than patch it in place.
  const moderation = useContentModeration(type, () => setRefresh((n) => n + 1));
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const say = (message: string) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };

  // The type is a URL key like the table's own state; changing it drops the page and the selection.
  const setType = (t: ContentType) => {
    const next = new URLSearchParams(sp.toString());
    if (t === 'work') next.delete('type');
    else next.set('type', t);
    next.delete('page');
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const columns: AdminColumn<AdminContentItem>[] = [
    {
      key: 'title',
      label: type === 'work' ? 'Œuvre' : 'Illustration',
      sortable: true,
      maxWidth: 360,
      render: (item) => (
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span aria-hidden="true" style={{ width: 17, height: 22, flex: 'none', border: '1px solid var(--line)', borderRadius: 4, ...coverStyle(item.id, item.cover) }} />
          <Link href={item.path} style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {item.title}
          </Link>
        </span>
      ),
    },
    { key: 'creators', label: 'Crédits', render: (item) => <span style={{ color: 'var(--muted)' }}>{item.creatorNames.join(', ')}</span> },
    { key: 'publishedAt', label: 'Publication', sortable: true, render: (item) => (item.publishedAt ? fmt(item.publishedAt) : '') },
    { key: 'state', label: 'Statut', render: (item) => <State item={item} /> },
  ];

  return (
    <section aria-labelledby="admin-content-title">
      <h2 id="admin-content-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 6 }}>
        Contenus
      </h2>
      <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted)' }}>Révoquer rend un contenu invisible pour le public, sans le supprimer.</p>

      <div role="group" aria-label="Type de contenu" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {CONTENT_TYPES.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={t === type}
            onClick={() => setType(t)}
            className={`ep-btn-compact ep-btn-compact--${t === type ? 'dark' : 'secondary'}`}
            style={{ minHeight: 44, padding: '0 14px' }}
          >
            {TYPE_LABEL[t]}
          </button>
        ))}
      </div>

      <AdminTable<AdminContentItem>
        path="/admin/content"
        title={TYPE_LABEL[type]}
        countLabel={(n) => `${n} ${type === 'work' ? (n === 1 ? 'œuvre' : 'œuvres') : n === 1 ? 'illustration' : 'illustrations'}`}
        columns={columns}
        filters={FILTERS}
        searchPlaceholder="Rechercher un titre"
        rowActions={(item, close) =>
          item.state === 'masque' ? (
            <MenuItem ariaLabel={`Rétablir, ${item.title}`} onClick={() => { close(); moderation.restore(item.id); }}>
              Rétablir
            </MenuItem>
          ) : (
            <MenuItem ariaLabel={`Révoquer, ${item.title}`} onClick={() => { close(); moderation.revoke(item.id); }}>
              Révoquer
            </MenuItem>
          )
        }
        bulkActions={[
          { label: 'Masquer', intent: 'danger', onRun: (rows, done) => setBulk({ status: 'hidden', rows, done }) },
          { label: 'Rétablir', intent: 'success', onRun: (rows, done) => setBulk({ status: 'visible', rows, done }) },
        ]}
        empty="Aucun contenu"
        canExport
        refreshKey={refresh}
      />

      {bulk && (
        <BulkDialog
          title={bulk.status === 'hidden' ? 'Masquer les contenus' : 'Rétablir les contenus'}
          confirmLabel={bulk.status === 'hidden' ? 'Masquer' : 'Rétablir'}
          intent={bulk.status === 'hidden' ? 'danger' : 'success'}
          reason={{ label: bulk.status === 'hidden' ? 'Motif, transmis aux personnes créditées' : 'Motif du rétablissement', max: CONTENT_MOTIF_MAX }}
          run={(reason) => adminBulk('/admin/content', { status: bulk.status, reason, ids: bulk.rows.map((r) => ({ type: r.type, id: r.id })) })}
          labelOf={(id) => bulk.rows.find((r) => r.id === id)?.title ?? id}
          onClose={(done) => {
            if (done) {
              bulk.done();
              setRefresh((n) => n + 1);
              say(bulk.status === 'hidden' ? 'Contenus masqués.' : 'Contenus rétablis.');
            }
            setBulk(null);
          }}
        >
          <p style={{ margin: 0 }}>
            {bulk.status === 'hidden'
              ? `Masquer ${bulk.rows.length} contenu${bulk.rows.length > 1 ? 's' : ''} ? Ils deviennent invisibles pour le public, sans être supprimés. Les personnes créditées reçoivent le motif.`
              : `Rétablir ${bulk.rows.length} contenu${bulk.rows.length > 1 ? 's' : ''} ? Ils redeviennent visibles pour le public.`}
          </p>
        </BulkDialog>
      )}

      {moderation.element}
      <Toast message={toast} />
    </section>
  );
}
