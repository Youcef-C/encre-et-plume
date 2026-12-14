'use client';

// DR-3 FE-6 — « Avis du lectorat ». Replica of the redesign P2: section head with the count +
// average and an ink « Laisser un avis » button, review cards two by two, and the « Votre avis » modal
// the button opens. Submit is still a stub (PUB-3 owns the real write path).
import { useEffect, useRef, useState } from 'react';
import type { WorkDetail, WorkReviewDto, AccountSummary } from '@encre-et-plume/shared';
import { ratingLabel } from '../../lib/work';
import { usePersonalAction } from '../../lib/usePersonalAction';
import { useScrollLock } from '../../lib/useScrollLock';
import { createBlock } from '../../lib/api';
import OverflowMenu, { MenuItem } from '../OverflowMenu';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import { XIcon } from '../icons';
import { sectionTitle } from './SynopsisBlock';
import { dotAvatar } from './Sidebar';
import Parts from '../Parts';

/** « Votre avis » — the modal the redesign draws under « Laisser un avis ». */
function ReviewModal({ account, onClose }: { account: AccountSummary | null; onClose: () => void }) {
  useScrollLock();
  const { trigger, notice } = usePersonalAction(account);
  const [note, setNote] = useState(0);
  const [draft, setDraft] = useState('');
  const [spoilers, setSpoilers] = useState(false);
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

  return (
    <div
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 70,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: 'color-mix(in srgb, var(--bar) 55%, transparent)',
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ep-avis-title"
        style={{ width: '100%', maxWidth: 300, background: 'var(--surface)', border: '1px solid var(--ink)', borderRadius: 4, overflow: 'hidden' }}
      >
        <div style={{ padding: '11px 14px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center' }}>
          <h2 id="ep-avis-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', margin: 0 }}>
            Votre avis
          </h2>
          <button
            ref={firstRef}
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            style={{ marginLeft: 'auto', background: 'none', border: 'none', padding: 4, cursor: 'pointer', color: 'var(--muted2)' }}
          >
            <XIcon size={14} />
          </button>
        </div>
        <div style={{ padding: '13px 14px', display: 'flex', flexDirection: 'column', gap: 11 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span id="ep-avis-note" style={{ fontSize: 10, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700 }}>
              Note
            </span>
            <span role="radiogroup" aria-labelledby="ep-avis-note" style={{ marginLeft: 'auto', display: 'flex' }}>
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={n === note}
                  aria-label={`${n} sur 5`}
                  onClick={() => setNote(n)}
                  className="ep-oeuvre-tap"
                  style={{ background: 'none', border: 'none', padding: 2, cursor: 'pointer' }}
                >
                  <span style={{ display: 'block', width: 18, height: 18, borderRadius: 4, background: n <= note ? 'var(--red)' : 'var(--line)' }} />
                </button>
              ))}
            </span>
          </div>
          <textarea
            aria-label="Votre avis"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Ce que vous en avez pensé…"
            className="ep-input"
            style={{ minHeight: 70, fontSize: 12, lineHeight: 1.45, padding: 10, resize: 'vertical' }}
          />
          <OnBrandCheckbox
            label={<span style={{ fontSize: 12 }}>Contient des spoilers</span>}
            checked={spoilers}
            onChange={(e) => setSpoilers(e.target.checked)}
          />
          <div style={{ fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45 }}>
            Un avis par personne, modifiable. Le groupe est prévenu mais ne peut pas le supprimer.
          </div>
          <div style={{ display: 'flex', gap: 7 }}>
            <button type="button" onClick={onClose} className="ep-btn-secondary ep-oeuvre-tap" style={{ flex: 1, fontSize: 12, padding: 9 }}>
              Annuler
            </button>
            <button type="button" onClick={trigger} className="ep-btn-primary ep-oeuvre-tap" style={{ flex: 1, fontSize: 12, padding: 9 }}>
              Publier l&apos;avis
            </button>
          </div>
          {notice && (
            <p role="status" style={{ margin: 0, fontSize: 12, color: 'var(--muted)', fontWeight: 700, textAlign: 'right' }}>
              Bientôt disponible
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ReviewsSection({ work, account }: { work: WorkDetail; account: AccountSummary | null }) {
  const [modalOpen, setModalOpen] = useState(false);
  // MC-10 F7 — mute (masquer) rides the review rows since PUB-2 comments are stubbed (deviation D2).
  const [reviews, setReviews] = useState<WorkReviewDto[]>(work.reviews);
  const [muteNotice, setMuteNotice] = useState<string | null>(null);

  // The lighter "mute" option — no confirm modal (story calls it the lighter action). On success
  // the server already omits that author for this viewer on the next read; hide their rows now.
  function muteAuthor(review: WorkReviewDto) {
    if (!review.authorId) return;
    const authorId = review.authorId;
    void createBlock({ userId: authorId, kind: 'mute' })
      .then(() => {
        setReviews((prev) => prev.filter((r) => r.authorId !== authorId));
        setMuteNotice('Commentaires masqués.');
      })
      .catch(() => setMuteNotice('Impossible de masquer ce compte. Réessayez.'));
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px 12px', flexWrap: 'wrap' }}>
        <h2 style={sectionTitle}>Avis du lectorat</h2>
        <span style={{ fontSize: 12, color: 'var(--muted2)' }}>
          <Parts
            peers
            items={[
              <>
                <b>{work.reviewCount}</b> avis
              </>,
              <>
                <b>{ratingLabel(work.ratingAvg)}</b> / 5
              </>,
            ]}
          />
        </span>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="ep-btn-dark ep-oeuvre-tap"
          style={{ fontSize: 12, padding: '8px 13px' }}
        >
          Laisser un avis
        </button>
      </div>

      {muteNotice && (
        <p role="status" style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 700, margin: 0 }}>
          {muteNotice}
        </p>
      )}

      {reviews.length > 0 && (
        <div className="ep-oeuvre-reviews">
          {reviews.map((review) => {
            // Mute is offered on other people's authored (non-null id) reviews to a signed-in viewer.
            const canMute = Boolean(account) && !!review.authorId && review.authorId !== account?.id && !review.hidden;
            // One score per card (redesign); the API rates story and art separately — show their mean.
            const score = ratingLabel((review.storyRating + review.artRating) / 2);
            return (
              <div key={review.id} style={{ background: 'var(--surface)', borderRadius: 4, padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {review.hidden ? (
                  <p style={{ fontSize: 12, color: 'var(--muted)', fontStyle: 'italic', margin: 0 }}>
                    Avis de <b style={{ fontStyle: 'normal' }}>{review.authorName}</b> masqué par la modération.
                  </p>
                ) : (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span aria-hidden="true" style={dotAvatar(24, null)} />
                      <b style={{ fontSize: 12 }}>{review.authorName}</b>
                      <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 700, color: 'var(--red-text)' }}>{score} / 5</span>
                      {canMute && (
                        <OverflowMenu
                          label={`Actions sur l'avis de ${review.authorName}`}
                          width={260}
                          triggerStyle={{ minWidth: 28, minHeight: 28, padding: '2px 8px', fontSize: 13 }}
                        >
                          {(close) => (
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
                        </OverflowMenu>
                      )}
                    </div>
                    <div style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--muted)' }}>{review.text}</div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {modalOpen && <ReviewModal account={account} onClose={() => setModalOpen(false)} />}
    </div>
  );
}
