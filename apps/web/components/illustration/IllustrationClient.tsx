'use client';

// DR-6 FE-T1 — illustration detail "/illustration/{id}" orchestrator. Mirrors OeuvreClient's
// state machine (loading/notfound/error/ready); getIllustrationMore fetches independently so a
// failure there never blanks the rest of the page (DR-1 pattern).
// Redesign P19: "‹ Retour à la galerie", then the artwork column (framed viewer, meta, comments)
// beside a 296px aside (actions, artist, Détails, Collections, owner card); one column ≤900px with
// the aside before the comments (illustration.css).
import BackButton from '../BackButton';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ApiError, IllustrationDetail, GalleryIllustrationCard } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { useSession } from '../../lib/session';
import { useAgeCleared } from '../../lib/ageGate';
import AgeGate from '../age/AgeGate';
import IllustrationViewer from './IllustrationViewer';
import IllustrationMeta from './IllustrationMeta';
import IllustrationCollections from './IllustrationCollections';
import IllustrationComments from './IllustrationComments';
import ArtistSidebar from './ArtistSidebar';
import IllustrationActions from './IllustrationActions';
import EditIllustrationForm from './EditIllustrationForm';
import ManageCollectionsModal from './ManageCollectionsModal';
import './illustration.css';

type State = 'loading' | 'ready' | 'notfound' | 'error' | 'age-refused';

// F-24 FE-6: `initialIllustration` is the anonymous payload the server wrapper already fetched for
// the page's metadata; it seeds the first render and the client refetch below replaces it.
export default function IllustrationClient({ id, initialIllustration = null }: { id: string; initialIllustration?: IllustrationDetail | null }) {
  const { account } = useSession();
  const router = useRouter();
  const cleared = useAgeCleared(account);
  // DR-14: the shared hook owns the loop — a transient failure keeps the skeleton and retries, so
  // only a terminal 4xx reaches 'notfound' / 'age-refused' / 'error'.
  const feed = useFetchState(() => api.getIllustration(id), [id], initialIllustration);
  const moreFeed = useFetchState(() => api.getIllustrationMore(id), [id]);
  const more: GalleryIllustrationCard[] = moreFeed.data ?? [];
  const error = feed.error as ApiError | null;
  // Local edits (FE-13 save, FE-5 collection membership) layered over the fetched detail; a refetch
  // or an id change drops them.
  const [detail, setDetail] = useOverride<IllustrationDetail | null>(feed.data);
  const state: State =
    feed.state === 'loading'
      ? 'loading'
      : feed.state === 'ready'
        ? 'ready'
        : error?.error === 'AGE_RESTRICTED'
          ? 'age-refused'
          : error?.statusCode === 404
            ? 'notfound'
            : 'error';
  // FE-13: owner-only edit of the illustration itself (distinct from the FE-5 collection-membership
  // "Modifier"). Saving commits the returned detail so title/byline/description/hashtags/Détails re-render.
  const [editOpen, setEditOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  // Live like count from the action card (after a J'aime toggle), shown in the byline.
  const [likeCount, setLikeCount] = useState<number | undefined>(undefined);

  if (state === 'loading') {
    return (
      <div
        role="status"
        aria-label="Chargement de l'illustration…"
        className="ep-skeleton-delayed"
        style={{ maxWidth: 1280, margin: '0 auto', padding: '22px 24px 48px' }}
      >
        <div aria-hidden="true" style={{ height: 600, background: 'var(--chip)', opacity: 0.5, borderRadius: 4 }} />
      </div>
    );
  }

  if (state === 'notfound') {
    return (
      <div style={{ maxWidth: 1280, margin: '0 auto', padding: '60px 24px', textAlign: 'center' }}>
        <BackButton fallbackHref="/galerie" fallbackLabel="Retour à la galerie" />
        <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(32px, 6vw, 56px)', textTransform: 'uppercase', margin: '20px 0 12px' }}>
          Illustration introuvable
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15 }}>Cette illustration n&apos;existe pas ou a été dépubliée.</p>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div role="alert" style={{ maxWidth: 1280, margin: '0 auto', padding: '60px 24px', textAlign: 'center' }}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700, marginBottom: 12 }}>
          {apiErrorMessage(error, 'Impossible de charger cette illustration.')}
        </p>
        <button type="button" onClick={feed.retry} className="ep-btn-primary">
          Réessayer
        </button>
      </div>
    );
  }

  // DR-10: logged-in minor — server-side hard gate, no retry/bypass.
  if (state === 'age-refused') {
    return (
      <div role="alert" style={{ maxWidth: 1280, margin: '0 auto', padding: '60px 24px', textAlign: 'center' }}>
        <p style={{ fontWeight: 700, marginBottom: 12 }}>
          {apiErrorMessage(error, 'Ce contenu est réservé aux adultes.')}
        </p>
        <BackButton fallbackHref="/galerie" fallbackLabel="Retour à la galerie" />
      </div>
    );
  }

  if (!detail) return null;

  // DR-10 (user-specified 2026-07-05): the gate now shows the page BLURRED behind it rather than
  // suppressing the content outright — real content only exists here once the server actually let
  // it load (visitor/self-declaration), unlike the 403 'age-refused' minor case above.
  const gated = detail.is18plus && !cleared;
  const isOwner = !!account && account.id === detail.artist.id;

  const content = (
    <>
      <BackButton fallbackHref="/galerie" fallbackLabel="Retour à la galerie" />

      <div className="ep-illustration-columns ep-illus-cols" style={{ marginTop: 14 }}>
        <div className="ep-illus-main" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <IllustrationViewer detail={detail} account={account} onModerationChange={(moderation) => setDetail({ ...detail, moderation })} />
          <IllustrationMeta detail={detail} likeCount={likeCount} />
          {isOwner && editOpen && (
            <EditIllustrationForm
              detail={detail}
              onClose={() => setEditOpen(false)}
              onSaved={(updated) => {
                setDetail(updated);
                setEditOpen(false);
              }}
            />
          )}
          {/* AD-4: a revoked illustration reaches its artist and the staff read-only: no comments, no reactions. */}
          {!detail.moderation && <IllustrationComments illustrationId={detail.id} account={account} />}
        </div>

        <ArtistSidebar
          artist={detail.artist}
          categoryLabel={detail.categoryLabel}
          publishedAt={detail.publishedAt}
          dimensionsLabel={detail.dimensionsLabel}
          tools={detail.tools}
          license={detail.license ?? '© Tous droits réservés'}
          more={more}
          account={account}
          actions={
            detail.moderation ? undefined : (
              <IllustrationActions
                detail={detail}
                account={account}
                onLikeCount={setLikeCount}
                onEdit={isOwner ? () => setEditOpen(true) : undefined}
                onManageCollections={isOwner ? () => setManageOpen(true) : undefined}
              />
            )
          }
          editAction={
            isOwner ? (
              <button type="button" onClick={() => setEditOpen(true)} className="ep-btn-dark" style={{ width: '100%', padding: '11px 14px' }}>
                Modifier l&apos;illustration
              </button>
            ) : undefined
          }
          belowDetails={<IllustrationCollections detail={detail} account={account} onManage={() => setManageOpen(true)} />}
        />
      </div>

      {isOwner && manageOpen && (
        <ManageCollectionsModal
          illustrationId={detail.id}
          currentCollections={detail.collections ?? []}
          onClose={() => setManageOpen(false)}
          onSaved={(collections) => setDetail((d) => (d ? { ...d, collections } : d))}
        />
      )}
    </>
  );

  return (
    <div style={{ maxWidth: 1280, margin: '0 auto', padding: '22px 24px 48px' }}>
      {/* AgeGate is a viewport-fixed overlay (no positioned ancestor needed), first in DOM order —
          see OeuvreClient for why this keeps the blurred content unreachable via the keyboard trap
          without extra `inert` plumbing. */}
      {gated && <AgeGate onBack={() => router.back()} />}
      {gated ? (
        <div aria-hidden="true" style={{ filter: 'blur(8px)', pointerEvents: 'none', userSelect: 'none' }}>
          {content}
        </div>
      ) : (
        content
      )}
    </div>
  );
}
