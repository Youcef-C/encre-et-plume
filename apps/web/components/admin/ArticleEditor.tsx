'use client';

// AD-8: the article editor (new or existing). The body is rich text (RichTextEditor), the cover goes through the media
// pipeline (F-10 presigned upload), and a live « Aperçu » comes from the SERVER sanitizer, read through the public
// page's own RichTextView, so what is previewed is what publishes.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { ARTICLE_BODY_MAX, ARTICLE_TITLE_MAX, NEWS_CATEGORIES, type AdminArticle, type MediaVariants, type NewsCategory } from '@encre-et-plume/shared';
import {
  createArticle, deleteArticle, getAdminArticle, getAdminContests, getMyContests, previewArticle, publishArticle, rejectArticle, unpublishArticle, updateArticle,
} from '../../lib/api';
import { ARTICLE_ACTION_LABEL, ARTICLE_STATUS_LABEL, NEWS_CATEGORY_LABEL } from '../../lib/news';
import { useEffectiveRole } from '../../lib/role';
import { useSession } from '../../lib/session';
import { formatPublishedDate } from '../../lib/illustration';
import { fmtDateTime } from '../../lib/sanctions';
import { useFetchState } from '../../lib/useFetchState';
import OnBrandSelect from '../form/OnBrandSelect';
import Parts from '../Parts';
import Spinner from '../Spinner';
import Toast from '../Toast';
import UploadControl from '../UploadControl';
import RichTextEditor from '../richtext/RichTextEditor';
import RichTextView from '../richtext/RichTextView';
import { ContestSidebar } from '../news/ArticleClient';
import '../news/news.css';
import { useReadOnly } from '../../lib/viewAs';

const NEW_CONTEST = '';

type ContestOption = { id: string; title: string; theme: string | null; prizes: string[]; deadline: string | null };

/**
 * `mode='editor'`: a verified editor's own contest article under /espace-editeur (their contests only; they send it for
 * approval and can neither publish nor schedule). `contestId` pre-links a new article to the contest it was started from.
 * It is a page rather than the story's modal: the body, preview and history need the room.
 */

export default function ArticleEditor({ id, mode = 'staff', contestId: initialContest }: { id?: string; mode?: 'staff' | 'editor'; contestId?: string }) {
  const router = useRouter();
  const { account } = useSession();
  const base = mode === 'editor' ? '/espace-editeur/actualites' : '/admin/articles';
  const { effectiveRole } = useEffectiveRole();
  // Only a publisher's save waits for approval; an admin writing from the publisher space keeps a staff draft (the API
  // decides by role), so they get the console's own wording.
  const forApproval = mode === 'editor' && effectiveRole === 'editor';
  const { state, data: loaded, retry } = useFetchState<AdminArticle | null>(() => (id ? getAdminArticle(id) : Promise.resolve(null)), [id]);
  const [article, setArticle] = useState<AdminArticle | null>(null);
  const cur = article ?? loaded;

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<NewsCategory>('concours');
  const [body, setBody] = useState('');
  const [cover, setCover] = useState<string | null>(null);
  const [contestId, setContestId] = useState(initialContest ?? NEW_CONTEST);
  const [when, setWhen] = useState('');
  const [seeded, setSeeded] = useState<string | null>(null);
  const [contests, setContests] = useState<ContestOption[]>([]);
  const [contestCursor, setContestCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { lock } = useReadOnly(); // Task 25
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reason, setReason] = useState('');
  const [needReason, setNeedReason] = useState(false);
  const [html, setHtml] = useState('');
  const [minutes, setMinutes] = useState(1);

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

  const loadContests = useCallback(async (cursor?: string) => {
    try {
      const r = await (mode === 'editor' ? getMyContests(cursor) : getAdminContests(cursor));
      const opts = r.items.map((c) => ({ id: c.id, title: c.title, theme: c.theme, prizes: c.prizes, deadline: c.deadline }));
      setContests((cur) => [...cur, ...opts.filter((o) => !cur.some((x) => x.id === o.id))]);
      setContestCursor(r.nextCursor);
    } catch {
      /* the picker keeps what it has */
    }
  }, [mode]);
  useEffect(() => {
    void loadContests();
  }, [loadContests]);

  // Live preview, debounced; a failure keeps the last render.
  useEffect(() => {
    if (!body.trim()) {
      setHtml('');
      return;
    }
    const t = setTimeout(() => previewArticle(body).then((p) => (setHtml(p.bodyHtml), setMinutes(p.readMinutes))).catch(() => {}), 350);
    return () => clearTimeout(t);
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
        router.replace(`${base}/${created.id}`);
        return created;
      }
      return updateArticle(id, { ...fields(), ...(cur?.status === 'draft' || cur?.status === 'scheduled' ? { scheduledAt: when ? new Date(when).toISOString() : null } : {}) });
    }, forApproval ? 'Article envoyé pour approbation.' : 'Brouillon enregistré.');
  const saveThen = (next: (aid: string) => Promise<AdminArticle>, done: string) =>
    act(async () => {
      let aid = id;
      if (!aid) aid = (await createArticle({ ...fields(), contestId: contestId || undefined, coverImage: cover ?? undefined })).id;
      else await updateArticle(aid, fields());
      const r = await next(aid);
      if (!id) router.replace(`${base}/${aid}`);
      return r;
    }, done);

  const status = cur?.status;
  const linked = contests.find((c) => c.id === contestId) ?? null;
  const staff = mode === 'staff' && (effectiveRole === 'admin' || effectiveRole === 'maintainer');
  const canApprove = staff && effectiveRole === 'admin' && status === 'pending_review';
  // An editor's article is the admin's to publish or schedule (the API enforces it; a rejected one only shows its draft actions to an admin).
  const canPublish = staff && status !== 'published' && status !== 'pending_review' && !(effectiveRole !== 'admin' && cur?.rejected);
  const valid = title.trim().length > 0 && body.trim().length > 0 && (mode === 'staff' || !!contestId);

  if (id && state === 'loading') return <div role="status" aria-busy="true" aria-label="Chargement de l'article" className="ep-skeleton-delayed ep-card" style={{ height: 200 }} />;
  if (id && (state === 'error' || !cur)) {
    return (
      <div className="ep-card" role="alert" style={{ padding: 17 }}>
        <p style={{ fontWeight: 700, margin: '0 0 10px' }}>Cet article est introuvable.</p>
        <Link href={base} className="ep-btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, padding: '0 16px', textDecoration: 'none' }} onClick={retry}>
          Retour aux articles
        </Link>
      </div>
    );
  }

  const btn = { minHeight: 44, padding: '0 16px' } as const;
  return (
    <section aria-labelledby="article-editor-title">
      <Link href={base} style={{ fontSize: 13, color: 'var(--muted)' }}>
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
        <div className="ep-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, '--ep-rte-sticky-top': '60px' } as CSSProperties}>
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 220px' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, fontWeight: 700 }}>
              Concours lié
              <OnBrandSelect value={contestId} onChange={(e) => setContestId(e.target.value)} style={{ minHeight: 44 }}>
                {mode === 'staff' && <option value="">Aucun concours</option>}
                {contests.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
                {contestId && !contests.some((c) => c.id === contestId) && <option value={contestId}>{cur?.contest?.title ?? 'Concours lié'}</option>}
              </OnBrandSelect>

            </label>
            {contestCursor && (
              <button type="button" className="ep-btn-secondary" onClick={() => loadContests(contestCursor)} style={{ minHeight: 44, padding: '0 12px', fontSize: 12, alignSelf: 'flex-start' }}>
                Voir plus de concours
              </button>
            )}
            </div>
          </div>

          <UploadControl kind="article" label="Image de couverture" currentUrl={cover} onUploaded={(m) => setCover((m.variants as MediaVariants).web ?? cover)} />

          <RichTextEditor label="Corps de l'article" value={body} onChange={setBody} maxTextLength={ARTICLE_BODY_MAX} imageKind="article" documentKind="article_document" />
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
          <div aria-live="polite" className={linked ? 'ep-news-article ep-news-article--aside' : undefined}>
            <div style={{ minWidth: 0 }}>
              <h3 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 30, lineHeight: 1, textTransform: 'uppercase', margin: '0 0 8px', overflowWrap: 'anywhere' }}>{title || 'Titre'}</h3>
              <p style={{ fontSize: 13, color: 'var(--muted)', margin: '0 0 12px' }}>
                <Parts lead items={[cur?.author?.displayName ?? account?.displayName ?? 'Vous', formatPublishedDate(cur?.publishedAt ?? cur?.scheduledAt ?? new Date().toISOString()), `${minutes} min de lecture`]} />
              </p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {cover && <img src={cover} alt="" className="ep-news-hero" />}
              {/* Sanitized by the API, read by the public page's own renderer. */}
              <RichTextView html={html} />
            </div>
            {linked && <ContestSidebar contest={{ id: linked.id, title: linked.title, theme: linked.theme, prizes: linked.prizes, href: `${mode === 'editor' ? '/espace-editeur/concours' : '/admin/concours'}/${linked.id}`, endsAt: linked.deadline }} />}
          </div>
        </div>
      </div>

      {error && (
        <p role="alert" style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '12px 0 0' }}>
          {error}
        </p>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 16, alignItems: 'center' }}>
        <button type="button" className="ep-btn-secondary" disabled={busy || !valid} {...lock} onClick={save} style={btn}>
          {forApproval ? 'Envoyer pour approbation' : 'Brouillon'}
        </button>
        <Link href={base} className="ep-btn-secondary" style={{ ...btn, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>
          Annuler
        </Link>
        {(canPublish || canApprove) && (
          <button
            type="button"
            className={canApprove ? 'ep-btn-success' : 'ep-btn-primary'}
            disabled={busy || !valid} {...lock}
            onClick={() => saveThen((aid) => publishArticle(aid, when && !canApprove ? new Date(when).toISOString() : undefined), when && !canApprove ? 'Publication programmée.' : canApprove ? 'Article approuvé et publié.' : 'Article publié.')}
            style={btn}
          >
            {canApprove ? 'Approuver et publier' : when ? 'Programmer' : 'Publier'}
          </button>
        )}
        {staff && status === 'published' && (
          <button type="button" className="ep-btn-dark" disabled={busy} {...lock} onClick={() => act(() => unpublishArticle(id!), 'Article dépublié.')} style={btn}>
            Dépublier
          </button>
        )}
        {id && (
          confirmDelete ? (
            <>
              <button type="button" className="ep-btn-danger" disabled={busy} {...lock} onClick={() => act(async () => { await deleteArticle(id); router.replace(base); }, 'Article supprimé.')} style={btn}>
                Confirmer la suppression
              </button>
              <button type="button" className="ep-btn-secondary" onClick={() => setConfirmDelete(false)} style={btn}>
                Annuler
              </button>
            </>
          ) : (
            <button type="button" className="ep-btn-danger-outline" disabled={busy} {...lock} onClick={() => setConfirmDelete(true)} style={btn}>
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
          <button type="button" className="ep-btn-danger-outline" disabled={busy} {...lock} onClick={() => (reason.trim() ? act(() => rejectArticle(id!, reason), 'Article refusé.') : setNeedReason(true))} style={{ ...btn, marginTop: 10 }}>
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
