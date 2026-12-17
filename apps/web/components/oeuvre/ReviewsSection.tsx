'use client';

// DR-3 FE-6 + PUB-3 — « Avis du lectorat ». Replica of the redesign P2 (section head, ink « Laisser un
// avis » button, review cards two by two, the « Votre avis » modal). Induced deviations, recorded in the
// PUB-3 report: the modal carries two pickers (Histoire, Dessin) as the story requires instead of one note,
// and the « Contient des spoilers » checkbox is dropped (no field behind it).
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  REVIEW_TEXT_MAX,
  type AccountSummary,
  type ApiError,
  type ModerationAction,
  type ReviewAggregates,
  type ReviewDto,
  type WorkCreatorDto,
  type WorkDetail,
} from '@encre-et-plume/shared';
import { ratingLabel } from '../../lib/work';
import { useScrollLock } from '../../lib/useScrollLock';
import { radioArrowKeys } from '../../lib/radioKeys';
import { useReport } from '../../lib/useReport';
import { useAuthGate } from '../../lib/useAuthGate';
import { createBlock, listReviews, moderateReview, saveReview } from '../../lib/api';
import ConfirmDialog from '../projet/ConfirmDialog';
import OverflowMenu, { MenuItem } from '../OverflowMenu';
import { XIcon } from '../icons';
import { sectionTitle } from './SynopsisBlock';
import { dotAvatar } from './Sidebar';
import Parts from '../Parts';
import { useReadOnly } from '../../lib/viewAs';
import './oeuvre.css'; // also mounted by the Studio's Infos tab, away from the Œuvre page

const messageOf = (e: unknown) => (e as Partial<ApiError>)?.message ?? 'Une erreur est survenue, réessayez.';

/** Five squares, 1 to 5, a labelled radio group (« Note Histoire »). */
function Rating({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span style={{ fontSize: 10, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700 }}>
        {label}
      </span>
      <span role="radiogroup" aria-label={`Note ${label}`} style={{ marginLeft: 'auto', display: 'flex' }}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={n === value}
            aria-label={`${n} sur 5, ${label}`}
            tabIndex={n === (value || 1) ? 0 : -1}
            onClick={() => onChange(n)}
            onKeyDown={(e) => radioArrowKeys(e, n - 1, 5, (i) => onChange(i + 1))}
            className="ep-oeuvre-tap"
            style={{ background: 'none', border: 'none', padding: 2, cursor: 'pointer' }}
          >
            <span style={{ display: 'block', width: 18, height: 18, borderRadius: 4, background: n <= value ? 'var(--red)' : 'var(--line)' }} />
          </button>
        ))}
      </span>
      <span aria-live="polite" style={{ fontSize: 11, color: 'var(--muted2)', minWidth: 24, textAlign: 'right' }}>
        {value ? `${value} / 5` : ''}
      </span>
    </div>
  );
}

/** « Votre avis » — the modal the redesign draws under « Laisser un avis »; prefilled when editing. */
function ReviewModal({ workId, mine, onClose, onSaved }: { workId: string; mine: ReviewDto | null; onClose: () => void; onSaved: (r: ReviewDto & ReviewAggregates) => void }) {
  useScrollLock();
  const { lock } = useReadOnly(); // Task 25
  const [story, setStory] = useState(mine?.storyRating ?? 0);
  const [art, setArt] = useState(mine?.artRating ?? 0);
  const [draft, setDraft] = useState(mine?.text ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    firstRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener?.focus(); // focus returns to « Laisser un avis »
    };
  }, []);

  async function submit() {
    if (!story || !art) {
      setError('Notez l’histoire et le dessin pour publier votre avis.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      const res = await saveReview(workId, { storyRating: story, artRating: art, text: draft.trim() });
      onSaved({ ...res.review, global: res.global, story: res.story, art: res.art, count: res.count });
    } catch (e) {
      setError(messageOf(e)); // ratings and text stay
      setPending(false);
    }
  }

  return (
    <div
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      style={{ position: 'fixed', inset: 0, zIndex: 70, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: 'color-mix(in srgb, var(--bar) 55%, transparent)' }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="ep-avis-title" style={{ width: '100%', maxWidth: 320, background: 'var(--surface)', border: '1px solid var(--ink)', borderRadius: 4, overflow: 'hidden' }}>
        <div style={{ padding: '11px 14px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center' }}>
          <h2 id="ep-avis-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', margin: 0 }}>
            Votre avis
          </h2>
          <button ref={firstRef} type="button" onClick={onClose} aria-label="Fermer" style={{ marginLeft: 'auto', background: 'none', border: 'none', padding: 4, cursor: 'pointer', color: 'var(--muted2)' }}>
            <XIcon size={14} />
          </button>
        </div>
        <div style={{ padding: '13px 14px', display: 'flex', flexDirection: 'column', gap: 11 }}>
          <Rating label="Histoire" value={story} onChange={setStory} />
          <Rating label="Dessin" value={art} onChange={setArt} />
          <textarea
            aria-label="Votre avis"
            value={draft}
            maxLength={REVIEW_TEXT_MAX}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Ce que vous en avez pensé…"
            className="ep-input"
            style={{ minHeight: 70, fontSize: 12, lineHeight: 1.45, padding: 10, resize: 'vertical' }}
          />
          <div style={{ fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45 }}>Un avis par personne, modifiable.</div>
          {error && (
            <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--red-text)', fontWeight: 700 }}>
              {error}
            </p>
          )}
          <div style={{ display: 'flex', gap: 7 }}>
            <button type="button" onClick={onClose} className="ep-btn-secondary ep-oeuvre-tap" style={{ flex: 1, fontSize: 12, padding: 9 }}>
              Annuler
            </button>
            <button type="button" onClick={submit} disabled={pending} {...lock} className="ep-btn-primary ep-oeuvre-tap" style={{ flex: 1, fontSize: 12, padding: 9 }}>
              {pending ? 'Publication…' : 'Publier mon avis'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** What the section reads of the work: the Studio's Infos tab mounts it from the workspace, where the
 *  first page and the averages are not loaded (the list endpoint fills them on mount). */
export type ReviewsWork = Pick<WorkDetail, 'id' | 'reviews' | 'ratingAvg' | 'ratingStoryAvg' | 'ratingArtAvg' | 'reviewCount'> & {
  team: (Partial<WorkCreatorDto> & { id: string })[];
};

export default function ReviewsSection({ work, account }: { work: ReviewsWork; account: AccountSummary | null }) {
  const [modalOpen, setModalOpen] = useState(false);
  // The work payload carries the first page; the list endpoint (blocks, mine, paging) takes over on mount.
  const [reviews, setReviews] = useState<ReviewDto[]>(work.reviews.map((r) => ({ ...r, authorSlug: null, createdAt: '', updatedAt: '' })));
  const [stats, setStats] = useState<ReviewAggregates>({ global: work.ratingAvg, story: work.ratingStoryAvg, art: work.ratingArtAvg, count: work.reviewCount });
  const [mine, setMine] = useState<ReviewDto | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [canModerate, setCanModerate] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<ReviewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const report = useReport(account);
  const gate = useAuthGate(account);

  const load = useCallback(
    (cursor?: string) =>
      listReviews(work.id, cursor)
        .then((res) => {
          setReviews((prev) => (cursor ? [...prev, ...res.reviews] : res.reviews));
          setStats({ global: res.global, story: res.story, art: res.art, count: res.count });
          setMine(res.mine);
          setCanModerate(res.canModerate);
          setNext(res.nextCursor);
        })
        .catch((e) => setNotice(messageOf(e)))
        .finally(() => setLoading(false)),
    [work.id],
  );
  useEffect(() => {
    void load();
  }, [load, account?.id]);

  function saved(r: ReviewDto & ReviewAggregates) {
    const { global, story, art, count, ...review } = r;
    setStats({ global, story, art, count });
    setMine(review);
    setReviews((prev) => (prev.some((x) => x.id === review.id) ? prev.map((x) => (x.id === review.id ? review : x)) : [review, ...prev]));
    setModalOpen(false);
    setNotice('Avis publié.');
  }

  // The lighter "mute" option: the server already omits that author for this viewer on the next read.
  function muteAuthor(review: ReviewDto) {
    if (!review.authorId) return;
    const authorId = review.authorId;
    void createBlock({ userId: authorId, kind: 'mute' })
      .then(() => {
        setReviews((prev) => prev.filter((r) => r.authorId !== authorId));
        setNotice('Commentaires masqués.');
      })
      .catch(() => setNotice('Impossible de masquer ce compte. Réessayez.'));
  }

  // AD-5. Delete asks first. A failure keeps the review as it was and says so; a restore reloads (the average and a hidden text only come from the server).
  async function moderate(review: ReviewDto, action: ModerationAction) {
    if (acting) return;
    setActing(review.id);
    setNotice(null);
    try {
      const res = await moderateReview(review.id, action);
      await load(); // the list and the average change with every state
      setNotice({ visible: 'Avis rétabli.', hidden: 'Avis masqué.', deleted: 'Avis supprimé.' }[res.status]);
    } catch (e) {
      setNotice(messageOf(e));
    } finally {
      setActing(null);
    }
  }

  const isCreator = !!account && work.team.some((m) => m.id === account.id);
  const canWrite = !isCreator && !mine?.hidden;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px 12px', flexWrap: 'wrap' }}>
        <h2 style={sectionTitle}>Avis du lectorat</h2>
        <span style={{ fontSize: 12, color: 'var(--muted2)' }}>
          <Parts
            peers
            items={[
              <>
                <b>{stats.count}</b> avis
              </>,
              <>
                <b>{ratingLabel(stats.global)}</b> / 5
              </>,
              <>
                Histoire <b>{ratingLabel(stats.story)}</b> / 5
              </>,
              <>
                Dessin <b>{ratingLabel(stats.art)}</b> / 5
              </>,
            ]}
          />
        </span>
        <span style={{ flex: 1 }} />
        {canWrite && (
          <button
            type="button"
            onClick={() => gate(() => setModalOpen(true))}
            aria-busy={gate.pending || undefined}
            className="ep-btn-dark ep-oeuvre-tap"
            style={{ fontSize: 12, padding: '8px 13px' }}
          >
            {mine ? 'Modifier mon avis' : 'Laisser un avis'}
          </button>
        )}
      </div>

      {notice && (
        <p role="status" style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 700, margin: 0 }}>
          {notice}
        </p>
      )}

      {loading ? (
        <div aria-busy="true" aria-label="Chargement des avis" className="ep-oeuvre-reviews">
          {[0, 1].map((i) => (
            <div key={i} style={{ height: 72, borderRadius: 4, background: 'repeating-linear-gradient(45deg,var(--hatch) 0 2px,transparent 2px 7px)' }} />
          ))}
        </div>
      ) : reviews.length === 0 ? (
        <p style={{ fontSize: 12, color: 'var(--muted2)', margin: 0 }}>Aucun avis pour le moment</p>
      ) : (
        <div className="ep-oeuvre-reviews">
          {reviews.map((review) => {
            const own = !!account && review.authorId === account.id;
            return (
              <div key={review.id} style={{ background: 'var(--surface)', borderRadius: 4, padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {review.hidden ? (
                  <>
                    <p style={{ fontSize: 12, color: 'var(--muted)', fontStyle: 'italic', margin: 0 }}>
                      Avis de <b style={{ fontStyle: 'normal' }}>{review.authorName}</b> masqué par la modération.
                    </p>
                    {canModerate && review.canRestore && (
                      <button
                        type="button"
                        data-adminctl
                        className="ep-btn-secondary ep-oeuvre-tap"
                        disabled={acting === review.id}
                        aria-busy={acting === review.id}
                        aria-label={`Rétablir l'avis de ${review.authorName}`}
                        onClick={() => void moderate(review, 'unhide')}
                        style={{ alignSelf: 'flex-start', fontSize: 12, padding: '8px 13px' }}
                      >
                        {acting === review.id ? 'Rétablissement…' : 'Rétablir'}
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span aria-hidden="true" style={dotAvatar(24, null)} />
                      <b style={{ fontSize: 12 }}>{review.authorName}</b>
                      <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 700, color: 'var(--red-text)' }}>
                        <Parts items={[`Histoire ${review.storyRating} / 5`, `Dessin ${review.artRating} / 5`]} />
                      </span>
                      {(!own || canModerate) && (
                        <OverflowMenu label={`Actions sur l'avis de ${review.authorName}`} width={260} triggerStyle={{ minWidth: 28, minHeight: 28, padding: '2px 8px', fontSize: 13 }}>
                          {(close) => (
                            <>
                              {account && review.authorId && !own && (
                                <MenuItem
                                  accent
                                  onClick={() => {
                                    close();
                                    muteAuthor(review);
                                  }}
                                >
                                  Masquer les commentaires de ce compte
                                </MenuItem>
                              )}
                              {!own && (
                                <MenuItem
                                  onClick={() => {
                                    close();
                                    report.open({ type: 'review', id: review.id });
                                  }}
                                >
                                  Signaler
                                </MenuItem>
                              )}
                              {canModerate && (
                                <>
                                  <MenuItem
                                    onClick={() => {
                                      close();
                                      void moderate(review, 'hide');
                                    }}
                                  >
                                    Masquer
                                  </MenuItem>
                                  <MenuItem
                                    accent
                                    onClick={() => {
                                      close();
                                      setToDelete(review);
                                    }}
                                  >
                                    Supprimer
                                  </MenuItem>
                                </>
                              )}
                            </>
                          )}
                        </OverflowMenu>
                      )}
                    </div>
                    {review.text && <div style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--muted)', whiteSpace: 'pre-wrap' }}>{review.text}</div>}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {next && (
        <button type="button" onClick={() => void load(next)} className="ep-btn-secondary ep-oeuvre-tap" style={{ alignSelf: 'center', fontSize: 12, padding: '8px 13px' }}>
          Voir plus d&apos;avis
        </button>
      )}

      {toDelete && (
        <ConfirmDialog
          title="Supprimer cet avis ?"
          message="L'avis disparaît de la page et de la note moyenne. Il reste conservé et l'équipe éditoriale peut le rétablir."
          confirmLabel="Supprimer"
          onCancel={() => setToDelete(null)}
          onConfirm={() => {
            const r = toDelete;
            setToDelete(null);
            void moderate(r, 'delete');
          }}
        />
      )}
      {modalOpen && <ReviewModal workId={work.id} mine={mine} onClose={() => setModalOpen(false)} onSaved={saved} />}
      {report.element}
    </div>
  );
}
