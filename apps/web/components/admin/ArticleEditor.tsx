'use client';

// AD-8: the article editor (new or existing). Markdown body with a toolbar, the cover through the media pipeline
// (F-10 presigned upload), and a live « Aperçu » that comes from the SERVER renderer: the same sanitizer and the same
// `.ep-news-body` styles as the public article page, so what is previewed is what publishes.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ARTICLE_BODY_MAX, ARTICLE_TITLE_MAX, NEWS_CATEGORIES, type AdminArticle, type AdminContestDto, type MediaVariants, type NewsCategory } from '@encre-et-plume/shared';
import {
  createArticle, deleteArticle, getAdminArticle, getAdminContests, previewArticle, publishArticle, rejectArticle, unpublishArticle, updateArticle,
} from '../../lib/api';
import { ARTICLE_ACTION_LABEL, ARTICLE_STATUS_LABEL, NEWS_CATEGORY_LABEL } from '../../lib/news';
import { useEffectiveRole } from '../../lib/role';
import { fmtDateTime } from '../../lib/sanctions';
import { useFetchState } from '../../lib/useFetchState';
import OnBrandSelect from '../form/OnBrandSelect';
import Spinner from '../Spinner';
import Toast from '../Toast';
import UploadControl from '../UploadControl';
import '../news/news.css';

const TOOLS: { label: string; run: (sel: string) => { text: string; select?: [number, number] } }[] = [
  { label: 'Gras', run: (s) => ({ text: `**${s || 'texte'}**` }) },
  { label: 'Italique', run: (s) => ({ text: `*${s || 'texte'}*` }) },
  { label: 'Titre H2', run: (s) => ({ text: `\n## ${s || 'Titre'}\n` }) },
  { label: 'Titre H3', run: (s) => ({ text: `\n### ${s || 'Titre'}\n` }) },
  { label: 'Liste à puces', run: (s) => ({ text: `\n- ${s || 'élément'}\n- ` }) },
  { label: 'Liste numérotée', run: (s) => ({ text: `\n1. ${s || 'élément'}\n2. ` }) },
  { label: 'Lien', run: (s) => ({ text: `[${s || 'texte du lien'}](https://)` }) },
  { label: 'Citation en exergue', run: (s) => ({ text: `\n> ${s || 'Citation'}\n` }) },
  { label: 'Séparateur', run: () => ({ text: '\n\n---\n\n' }) },
  { label: 'Code', run: (s) => ({ text: `\`${s || 'code'}\`` }) },
];

const NEW_CONTEST = '';

export default function ArticleEditor({ id }: { id?: string }) {
  const router = useRouter();
  const { effectiveRole } = useEffectiveRole();
  const { state, data: loaded, retry } = useFetchState<AdminArticle | null>(() => (id ? getAdminArticle(id) : Promise.resolve(null)), [id]);
  const [article, setArticle] = useState<AdminArticle | null>(null);
  const cur = article ?? loaded;

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<NewsCategory>('concours');
  const [body, setBody] = useState('');
  const [cover, setCover] = useState<string | null>(null);
  const [contestId, setContestId] = useState(NEW_CONTEST);
  const [when, setWhen] = useState('');
  const [seeded, setSeeded] = useState<string | null>(null);
  const [contests, setContests] = useState<AdminContestDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reason, setReason] = useState('');
  const [needReason, setNeedReason] = useState(false);
  const [html, setHtml] = useState('');
  const [minutes, setMinutes] = useState(1);
  const area = useRef<HTMLTextAreaElement>(null);

  // Seed the form once per loaded article (a save returns the fresh article and re-seeds nothing the person is typing).
  useEffect(() => {
    if (!cur || seeded === cur.id) return;
    setSeeded(cur.id);
    setTitle(cur.title);
    setCategory(cur.category);
    setBody(cur.body);
    setCover(cur.coverImage);
    setContestId(cur.contest?.id ?? NEW_CONTEST);
    setWhen(cur.scheduledAt ? cur.scheduledAt.slice(0, 16) : '');
  }, [cur, seeded]);

  useEffect(() => {
    getAdminContests().then((r) => setContests(r.items)).catch(() => {});
  }, []);

  // Live preview, debounced; a failure keeps the last render.
  useEffect(() => {
    if (!body.trim()) {
      setHtml('');
      return;
    }
    const t = setTimeout(() => previewArticle(body).then((p) => (setHtml(p.bodyHtml), setMinutes(p.readMinutes))).catch(() => {}), 350);
    return () => clearTimeout(t);
  }, [body]);

  const insert = useCallback((run: (s: string) => { text: string }) => {
    const el = area.current;
    const [a, b] = el ? [el.selectionStart, el.selectionEnd] : [body.length, body.length];
    const out = run(body.slice(a, b)).text;
    setBody(body.slice(0, a) + out + body.slice(b));
    requestAnimationFrame(() => el?.focus());
  }, [body]);

  const fail = (e: unknown) => setError((e as { message?: string }).message ?? "L'opération a échoué.");
  const act = async (fn: () => Promise<AdminArticle | void>, done: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (r) setArticle(r);
      setToast(done);
    } catch (e) {
      fail(e); // the form keeps what was typed
    } finally {
      setBusy(false);
    }
  };

  const fields = () => ({ title, category, body, coverImage: cover, contestId: contestId || null });
  const save = () =>
    act(async () => {
      if (!id) {
        const created = await createArticle({ ...fields(), contestId: contestId || undefined, coverImage: cover ?? undefined });
        router.replace(`/admin/articles/${created.id}`);
        return created;
      }
      return updateArticle(id, { ...fields(), ...(cur?.status === 'draft' || cur?.status === 'scheduled' ? { scheduledAt: when ? new Date(when).toISOString() : null } : {}) });
    }, 'Brouillon enregistré.');
  const saveThen = (next: (aid: string) => Promise<AdminArticle>, done: string) =>
    act(async () => {
      let aid = id;
      if (!aid) aid = (await createArticle({ ...fields(), contestId: contestId || undefined, coverImage: cover ?? undefined })).id;
      else await updateArticle(aid, fields());
      const r = await next(aid);
      if (!id) router.replace(`/admin/articles/${aid}`);
      return r;
    }, done);

  const status = cur?.status;
  const staff = effectiveRole === 'admin' || effectiveRole === 'maintainer';
  const canApprove = effectiveRole === 'admin' && status === 'pending_review';
  const canPublish = staff && status !== 'published' && status !== 'pending_review';
  const valid = title.trim().length > 0 && body.trim().length > 0;

  if (id && state === 'loading') return <div role="status" aria-busy="true" aria-label="Chargement de l'article" className="ep-skeleton-delayed ep-card" style={{ height: 200 }} />;
  if (id && (state === 'error' || !cur)) {
    return (
      <div className="ep-card" role="alert" style={{ padding: 17 }}>
        <p style={{ fontWeight: 700, margin: '0 0 10px' }}>Cet article est introuvable.</p>
        <Link href="/admin/articles" className="ep-btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, padding: '0 16px', textDecoration: 'none' }} onClick={retry}>
          Retour aux articles
        </Link>
      </div>
    );
  }

  const btn = { minHeight: 44, padding: '0 16px' } as const;
  return (
    <section aria-labelledby="article-editor-title">
      <Link href="/admin/articles" style={{ fontSize: 13, color: 'var(--muted)' }}>
        ‹ Actualités
      </Link>
      <h2 id="article-editor-title" className="ep-page-title" style={{ fontSize: 28, margin: '6px 0 4px' }}>
        {id ? "Modifier l'article" : 'Nouvel article'}
      </h2>
      {status && <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted)' }}>{ARTICLE_STATUS_LABEL[cur?.status === 'draft' && cur.scheduledAt ? 'scheduled' : status]}</p>}
      {cur?.rejectionReason && (
        <p role="note" className="ep-card" style={{ padding: 12, fontSize: 14, margin: '0 0 14px' }}>
          Refusé : {cur.rejectionReason}
        </p>
      )}

      <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 360px), 1fr))', alignItems: 'start' }}>
        <div className="ep-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, fontWeight: 700 }}>
            Titre
            <input className="ep-input" value={title} maxLength={ARTICLE_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} style={{ minHeight: 44 }} />
          </label>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, fontWeight: 700, flex: '1 1 180px' }}>
              Catégorie
              <OnBrandSelect value={category} onChange={(e) => setCategory(e.target.value as NewsCategory)} style={{ minHeight: 44 }}>
                {NEWS_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {NEWS_CATEGORY_LABEL[c]}
                  </option>
                ))}
              </OnBrandSelect>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, fontWeight: 700, flex: '1 1 220px' }}>
              Concours lié
              <OnBrandSelect value={contestId} onChange={(e) => setContestId(e.target.value)} style={{ minHeight: 44 }}>
                <option value="">Aucun concours</option>
                {contests.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </OnBrandSelect>
            </label>
          </div>

          <UploadControl kind="article" label="Image de couverture" currentUrl={cover} onUploaded={(m) => setCover((m.variants as MediaVariants).web ?? cover)} />

          <div role="toolbar" aria-label="Mise en forme" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {TOOLS.map((t) => (
              <button key={t.label} type="button" className="ep-btn-secondary ep-btn-compact--secondary" title={t.label} aria-label={t.label} onClick={() => insert(t.run)} style={{ minHeight: 44, minWidth: 44, padding: '0 10px', fontSize: 13 }}>
                {t.label}
              </button>
            ))}
          </div>
          <details>
            <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 700, minHeight: 44, display: 'flex', alignItems: 'center' }}>Image dans le texte</summary>
            <UploadControl
              kind="article"
              label="Ajouter une image"
              onUploaded={(m) => insert(() => ({ text: `\n![Description de l'image](${(m.variants as MediaVariants).web} "Légende")\n` }))}
            />
          </details>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, fontWeight: 700 }}>
            Corps de l&apos;article
            <textarea ref={area} className="ep-input" value={body} maxLength={ARTICLE_BODY_MAX} onChange={(e) => setBody(e.target.value)} rows={16} style={{ fontFamily: 'ui-monospace, monospace', fontSize: 14, resize: 'vertical' }} />
          </label>
          {staff && (status === undefined || status === 'draft' || status === 'scheduled') && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, fontWeight: 700 }}>
              Publication programmée
              <input type="datetime-local" className="ep-input" value={when} onChange={(e) => setWhen(e.target.value)} style={{ minHeight: 44 }} />
            </label>
          )}
        </div>

        <div className="ep-card" style={{ padding: 16 }}>
          <div className="ep-eyebrow" style={{ marginBottom: 8 }}>
            Aperçu
          </div>
          <div aria-live="polite">
            <h3 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 30, lineHeight: 1, textTransform: 'uppercase', margin: '0 0 8px', overflowWrap: 'anywhere' }}>{title || 'Titre'}</h3>
            <p style={{ fontSize: 13, color: 'var(--muted)', margin: '0 0 12px' }}>{minutes} min de lecture</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {cover && <img src={cover} alt="" className="ep-news-hero" />}
            {/* Rendered and sanitized by the API (the public page's own renderer). */}
            <div className="ep-news-body" dangerouslySetInnerHTML={{ __html: html }} />
          </div>
        </div>
      </div>

      {error && (
        <p role="alert" style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '12px 0 0' }}>
          {error}
        </p>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 16, alignItems: 'center' }}>
        <button type="button" className="ep-btn-secondary" disabled={busy || !valid} onClick={save} style={btn}>
          Brouillon
        </button>
        {(canPublish || canApprove) && (
          <button
            type="button"
            className={canApprove ? 'ep-btn-success' : 'ep-btn-primary'}
            disabled={busy || !valid}
            onClick={() => saveThen((aid) => publishArticle(aid, when && !canApprove ? new Date(when).toISOString() : undefined), when && !canApprove ? 'Publication programmée.' : canApprove ? 'Article approuvé et publié.' : 'Article publié.')}
            style={btn}
          >
            {canApprove ? 'Approuver et publier' : when ? 'Programmer' : 'Publier'}
          </button>
        )}
        {staff && status === 'published' && (
          <button type="button" className="ep-btn-dark" disabled={busy} onClick={() => act(() => unpublishArticle(id!), 'Article dépublié.')} style={btn}>
            Dépublier
          </button>
        )}
        {id && (
          confirmDelete ? (
            <>
              <button type="button" className="ep-btn-danger" disabled={busy} onClick={() => act(async () => { await deleteArticle(id); router.replace('/admin/articles'); }, 'Article supprimé.')} style={btn}>
                Confirmer la suppression
              </button>
              <button type="button" className="ep-btn-secondary" onClick={() => setConfirmDelete(false)} style={btn}>
                Annuler
              </button>
            </>
          ) : (
            <button type="button" className="ep-btn-danger-outline" disabled={busy} onClick={() => setConfirmDelete(true)} style={btn}>
              Supprimer
            </button>
          )
        )}
        {busy && <Spinner />}
      </div>

      {canApprove && (
        <div className="ep-card" style={{ padding: 16, marginTop: 16, maxWidth: 560 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, fontWeight: 700 }}>
            Motif du refus
            <textarea className="ep-input" rows={3} value={reason} maxLength={500} aria-invalid={needReason} onChange={(e) => { setReason(e.target.value); setNeedReason(false); }} />
          </label>
          {needReason && <p role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '6px 0 0' }}>Indiquez le motif du refus.</p>}
          <button type="button" className="ep-btn-danger-outline" disabled={busy} onClick={() => (reason.trim() ? act(() => rejectArticle(id!, reason), 'Article refusé.') : setNeedReason(true))} style={{ ...btn, marginTop: 10 }}>
            Refuser
          </button>
        </div>
      )}

      {cur && cur.events.length > 0 && (
        <div style={{ marginTop: 22 }}>
          <h3 style={{ fontSize: 16, margin: '0 0 8px' }}>Historique</h3>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {cur.events.map((e) => (
              <li key={e.id}>
                <b>{ARTICLE_ACTION_LABEL[e.action] ?? e.action}</b> par {e.actor?.displayName ?? 'le planificateur'}, le {fmtDateTime(e.createdAt)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Toast message={toast} />
    </section>
  );
}
