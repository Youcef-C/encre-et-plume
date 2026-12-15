'use client';

// 4A — « À la une » hero. Replica of the redesign Accueil hero (Studio - Directions, #4a): dark left
// half (red eyebrow « Chapitre N · publié … », Anton title, synopsis, meta line, « Lire maintenant »
// · « Reprendre au ch. N » · « ＋ Ma liste ») and the cover on the right with the owner's credits bar
// laid over its bottom edge — one card, split 50 / 50, fixed height (owner: switching slides never
// resizes it). The redesign draws one slide; several featured works keep the carousel: dots are the
// only control (owner: no arrows; ←/→ on a focused dot moves slides), 6 s auto-advance paused on
// hover / reduced motion.
// Data: FeaturedWork lists the slides; the active slide's synopsis, genre/themes, chapter count,
// team (credits) and latest chapter (eyebrow) come from GET /works/:slug (+ its last chapters page),
// fetched once per slide. « Reprendre » reads the viewer's reading history (passed in by the page).
// The redesign's « N lecteur·rices » is omitted: the API has no reader count.
// DR-9: « ＋ Ma liste » is the real per-slide save toggle.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  WORK_CHAPTER_PAGE_SIZE,
  type FeaturedWork,
  type ReactionStateResponse,
  type ReadingHistoryEntry,
  type WorkChapterDto,
  type WorkDetail,
} from '@encre-et-plume/shared';
import { useSession } from '../lib/session';
import { useAgeCleared } from '../lib/ageGate';
import { useReaction } from '../lib/useReaction';
import { publishedLabel } from '../lib/home';
import { creditLabel } from '../lib/credits';
import * as api from '../lib/api';
import { CheckIcon } from './icons';
import { dotAvatar } from './oeuvre/Sidebar';
import Cover18Overlay from './age/Cover18Overlay';
import Parts from './Parts';

const AUTO_ADVANCE_MS = 6000;

type Detail = { work: WorkDetail; latest: WorkChapterDto | null } | null;

async function loadDetail(slug: string): Promise<Detail> {
  try {
    const work = await api.getWork(slug);
    // Chapters list ascending: the latest one is the last row of the last page.
    const page = Math.max(1, Math.ceil(work.chapterCount / WORK_CHAPTER_PAGE_SIZE));
    const chapters = work.chapterCount > 0 ? await api.getWorkChapters(slug, page).catch(() => null) : null;
    const items = chapters?.items ?? [];
    return { work, latest: items[items.length - 1] ?? null };
  } catch {
    return null;
  }
}

export default function HeroCarousel({ slides, history = [] }: { slides: FeaturedWork[]; history?: ReadingHistoryEntry[] }) {
  const [active, setActive] = useState(0);
  const [hovered, setHovered] = useState(false);
  const { account } = useSession();
  const cleared = useAgeCleared(account);
  const timerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  const count = slides.length;
  const next = () => setActive((i) => (i + 1) % count);
  const dotRefs = useRef<(HTMLButtonElement | null)[]>([]);
  /** ←/→ on a focused dot: move the slide and keep focus on its dot. */
  const onDotKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const to = (i + (e.key === 'ArrowRight' ? 1 : -1) + count) % count;
    setActive(to);
    dotRefs.current[to]?.focus();
  };

  useEffect(() => {
    if (count <= 1) return;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion || hovered) return;
    timerRef.current = setInterval(next, AUTO_ADVANCE_MS);
    return () => clearInterval(timerRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count, hovered, active]);

  // DR-9: hydrate every slide's saved state in one GET /reactions/state call.
  const [reactionState, setReactionState] = useState<ReactionStateResponse>({});
  useEffect(() => {
    if (!account || count === 0) {
      setReactionState({});
      return;
    }
    let cancelled = false;
    api
      .getReactionState('work', slides.map((s) => s.slug))
      .then((state) => {
        if (!cancelled) setReactionState(state);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, count]);

  // Hook order must stay stable across renders — compute `slide` before the early return and
  // fall back to an empty targetId when the carousel has no slides yet.
  const slide = slides[active];
  const slug = slide?.slug;

  // One detail fetch per slide, kept for the carousel's lifetime (auto-advance never refetches).
  const [details, setDetails] = useState<Record<string, Detail>>({});
  const requested = useRef(new Set<string>());
  useEffect(() => {
    if (!slug || requested.current.has(slug)) return;
    requested.current.add(slug);
    void loadDetail(slug).then((d) => setDetails((m) => ({ ...m, [slug]: d })));
  }, [slug]);

  const save = useReaction({
    targetType: 'work',
    targetId: slug ?? '',
    kind: 'save',
    account,
    initialActive: slide ? (reactionState[slide.slug]?.saved ?? false) : false,
    initialCount: 0,
  });
  if (count === 0 || !slide) return null;

  const detail = details[slide.slug] ?? null;
  const work = detail?.work ?? null;
  const resume = history.find((e) => e.workSlug === slide.slug) ?? null;
  const meta = work
    ? [work.genre, ...work.themes.slice(0, 1), <><b>{work.chapterCount}</b> chapitre{work.chapterCount > 1 ? 's' : ''}</>]
    : [slide.meta];

  return (
    <section
      aria-roledescription={count > 1 ? 'carrousel' : undefined}
      aria-label="À la une"
      className="acc-hero"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div className="acc-hero-text">
        {detail?.latest && (
          <div className="acc-hero-eyebrow">
            <Parts items={[`Chapitre ${detail.latest.number}`, publishedLabel(detail.latest.publishedAt)]} />
          </div>
        )}
        <h2 data-testid="hero-slide-title" className="acc-hero-title">
          {slide.title}
        </h2>
        {work?.synopsis && <p className="acc-hero-synopsis">{work.synopsis}</p>}
        <div className="acc-hero-meta">
          <Parts peers items={meta} />
        </div>
        <div className="acc-hero-actions">
          <Link
            href={`/oeuvre/${slide.slug}`}
            className="ep-btn-primary"
            style={{ fontSize: 14, padding: '13px 26px', textDecoration: 'none', whiteSpace: 'nowrap' }}
          >
            Lire maintenant
          </Link>
          {resume && (
            <Link href={`/lecteur/${slide.slug}?chapitre=${resume.chapterNumber}&page=${resume.page}`} className="acc-ghost">
              Reprendre au ch. {resume.chapterNumber}
            </Link>
          )}
          <button
            type="button"
            onClick={save.toggle}
            className="acc-ghost"
            style={{ padding: '13px 18px' }}
            aria-pressed={save.active}
            aria-label={save.active ? 'Retirer de ma liste' : 'Ajouter à ma liste'}
            title={save.active ? 'Retirer de ma liste' : 'Ajouter à ma liste'}
          >
            {save.active ? (
              <>
                <CheckIcon size={13} /> Dans ma liste
              </>
            ) : (
              '＋ Ma liste'
            )}
          </button>
        </div>

      </div>

      <div className="acc-hero-cover">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {slide.cover && <img src={slide.cover} alt="" />}
        <Cover18Overlay is18plus={slide.is18plus} cleared={cleared} label="Œuvre 18+" />
        {work && work.team.length > 0 && (
          <div className="acc-hero-credits">
            {work.team.map((m) => (
              <Link key={m.id} href={`/${m.slug}`}>
                <span aria-hidden="true" style={dotAvatar(22, m.avatar)} />
                <b>{m.name}</b>
                <span style={{ color: 'var(--bar-dim)' }}>{creditLabel(m.role)}</span>
              </Link>
            ))}
          </div>
        )}
      </div>

      {count > 1 && (
        <div className="acc-hero-nav" role="group" aria-label="Diapositives">
          {slides.map((s, i) => (
            <button
              key={s.id}
              ref={(el) => {
                dotRefs.current[i] = el;
              }}
              type="button"
              onClick={() => setActive(i)}
              onKeyDown={(e) => onDotKey(e, i)}
              aria-label={`Diapositive ${i + 1} sur ${count}`}
              aria-current={i === active}
              className="acc-hero-dot"
            >
              <span />
            </button>
          ))}
        </div>
      )}

      <div aria-live="polite" role="status" className="sr-only">
        {slide.title}
      </div>
    </section>
  );
}
