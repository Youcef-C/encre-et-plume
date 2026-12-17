'use client';

// DR-3 FE-1 — Work page "Œuvre" composition/shell. Replica of the redesign P2 « ŒUVRE » (full-bleed
// hero band, then the 1280 body: main column + 252px aside).
// getWork drives the page state (loading/ready/notfound/error); chapters/planches are fetched
// independently — one failing never blanks the rest of the page (DR-1 pattern).

import BackButton from '../BackButton';
import { useRouter } from 'next/navigation';
import { isWork18Plus, WORK_FORMAT_ILLUSTRATIONS, type ApiError, type WorkDetail, type WorkChaptersResponse, type PlancheDto } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { useSession } from '../../lib/session';
import { useStaffView } from '../../lib/role';
import { useAgeCleared } from '../../lib/ageGate';
import AgeGate from '../age/AgeGate';
import WorkHero from './WorkHero';
import CollectionOeuvre from './CollectionOeuvre';
import SynopsisBlock from './SynopsisBlock';
import ChapterList from './ChapterList';
import PlancheGrid from './PlancheGrid';
import ReviewsSection from './ReviewsSection';
import { DetailsSidebar, SupportCard, FundingGoals, EditorCard } from './Sidebar';
import ShareReportBox from './ShareReportBox';
import { isMatureContent } from '../../lib/mature';
import './oeuvre.css';

type State = 'loading' | 'ready' | 'notfound' | 'error' | 'age-refused';

// F-24 FE-6: `initialWork` is the anonymous payload the server wrapper already fetched for the
// page's metadata. It seeds the first render (so a crawler reads the title and synopsis) and is
// then replaced by the client refetch below, which is the one that carries the session.
export default function OeuvreClient({ slug, initialWork = null }: { slug: string; initialWork?: WorkDetail | null }) {
  const { account } = useSession();
  const router = useRouter();
  // Task 24: the « Éditeur » card, for verified publishers and admins (the viewed role).
  const publisherTools = useStaffView(account)('editor');
  const cleared = useAgeCleared(account);
  // DR-14: the shared hook owns the loop — a transient failure keeps the skeleton above and retries,
  // so only a terminal 4xx still reaches 'notfound' / 'age-refused' / 'error' (DR-3, DR-10 intact).
  const workFeed = useFetchState(() => api.getWork(slug), [slug], initialWork);
  // AD-4: a revoke or restore from the moderation bar updates the page in place.
  const [work, setWork] = useOverride<WorkDetail | null>(workFeed.data);
  const error = workFeed.error as ApiError | null;
  const state: State =
    workFeed.state === 'loading'
      ? 'loading'
      : workFeed.state === 'ready'
        ? 'ready'
        : error?.error === 'AGE_RESTRICTED'
          ? 'age-refused'
          : error?.statusCode === 404
            ? 'notfound'
            : 'error';

  // DR-12: a collection (format 'Illustration(s)') has no chapters/planches — skip those fetches once
  // the format is known. `work` is null on the first render (guard returns), so nothing fires early.
  // AD-4: a revoked work serves no public list (chapters, planches): its creators and the staff see the page read-only.
  const skipSubFeeds = !work || work.format === WORK_FORMAT_ILLUSTRATIONS || !!work.moderation;
  const chaptersFeed = useFetchState(
    () => (skipSubFeeds ? Promise.resolve(null) : api.getWorkChapters(slug, 1)),
    [slug, skipSubFeeds],
  );
  const planchesFeed = useFetchState(
    () => (skipSubFeeds ? Promise.resolve(null) : api.getWorkPlanches(slug)),
    [slug, skipSubFeeds],
  );
  const chapters: WorkChaptersResponse | null = chaptersFeed.data;
  const planches: PlancheDto[] = planchesFeed.data ?? [];

  if (state === 'loading') {
    return (
      <div
        role="status"
        aria-label="Chargement de l'œuvre…"
        className="ep-skeleton-delayed ep-oeuvre-hero"
      >
        <div className="ep-oeuvre-hero-inner">
          <div aria-hidden="true" className="ep-oeuvre-cover" style={{ aspectRatio: '3 / 4', background: 'var(--bar-line)', borderRadius: 4 }} />
          <div className="ep-oeuvre-hero-info">
            <div aria-hidden="true" style={{ height: 48, width: '60%', background: 'var(--bar-line)', marginBottom: 16, borderRadius: 4 }} />
            <div aria-hidden="true" style={{ height: 16, width: '40%', background: 'var(--bar-line)', borderRadius: 4 }} />
          </div>
        </div>
      </div>
    );
  }

  if (state === 'notfound') {
    return (
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '60px 28px', textAlign: 'center' }}>
        <BackButton fallbackHref="/decouvrir" fallbackLabel="Retour au catalogue" />
        <h1 className="ep-page-title" style={{ fontSize: 'clamp(32px, 6vw, 56px)', margin: '20px 0 12px' }}>
          Œuvre introuvable
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 14 }}>Cette œuvre n&apos;existe pas ou a été dépubliée.</p>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div role="alert" style={{ maxWidth: 1100, margin: '0 auto', padding: '60px 28px', textAlign: 'center' }}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700, marginBottom: 12 }}>
          {apiErrorMessage(error, 'Impossible de charger cette œuvre.')}
        </p>
        <button type="button" onClick={workFeed.retry} className="ep-btn-primary">
          Réessayer
        </button>
      </div>
    );
  }

  // DR-10: logged-in minor — server-side hard gate, no retry/bypass.
  if (state === 'age-refused') {
    return (
      <div role="alert" style={{ maxWidth: 1100, margin: '0 auto', padding: '60px 28px', textAlign: 'center' }}>
        <p style={{ fontWeight: 700, marginBottom: 12 }}>
          {apiErrorMessage(error, 'Ce contenu est réservé aux adultes.')}
        </p>
        <BackButton fallbackHref="/decouvrir" fallbackLabel="Retour au catalogue" />
      </div>
    );
  }

  if (!work) return null;

  // DR-12: collection Œuvre variant — reuses the ŒUVRE shell but the member grid replaces the
  // chapters/planches branch (no reader flow). The 18+ gate below still applies uniformly.
  if (work.format === WORK_FORMAT_ILLUSTRATIONS) {
    const gatedCollection = isWork18Plus(work.audienceRating) && !cleared;
    const collectionContent = <CollectionOeuvre work={work} account={account} />;
    return (
      <div>
        {gatedCollection && <AgeGate onBack={() => router.back()} />}
        {gatedCollection ? (
          <div aria-hidden="true" style={{ filter: 'blur(8px)', pointerEvents: 'none', userSelect: 'none' }}>
            {collectionContent}
          </div>
        ) : (
          collectionContent
        )}
      </div>
    );
  }

  // DR-10 (user-specified 2026-07-05): the gate now shows the page BLURRED behind it rather than
  // suppressing the content outright — real content only exists here once the server actually
  // let it load (visitor/self-declaration), so there is something to blur (unlike the 403
  // 'age-refused' minor case above, which never fetches content at all).
  const gated = isWork18Plus(work.audienceRating) && !cleared;

  const content = (
    <>
      <WorkHero work={work} account={account} onModerationChange={(moderation) => setWork((w) => w && { ...w, moderation })} />

      <div className="ep-oeuvre-body">
        <div className="ep-oeuvre-main">
          <SynopsisBlock work={work} />
          {chapters && <ChapterList slug={slug} initialData={chapters} />}
          <PlancheGrid planches={planches} />
          {!work.moderation && <ReviewsSection work={work} account={account} />}
        </div>

        <aside className="ep-oeuvre-side">
          <SupportCard work={work} />
          {publisherTools && !work.moderation && <EditorCard work={work} account={account} />}
          <DetailsSidebar format={work.format} publishedAt={work.publishedAt} />
          {!work.moderation && <ShareReportBox account={account} workId={work.id} mature={isMatureContent(work.genre, work.hashtags)} />}
          <FundingGoals goals={work.fundingGoals} />
        </aside>
      </div>
    </>
  );

  return (
    <div>
      {/* AgeGate is a viewport-fixed overlay (no positioned ancestor needed) rendered BEFORE the
          blurred content in DOM order: its own Tab-wrap trap only guards forward navigation past
          its last control, so keeping it first means a Shift+Tab from the auto-focused title
          escapes to the page chrome above (pre-existing behavior), never into the blurred content
          below — no extra `inert` plumbing needed. */}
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
