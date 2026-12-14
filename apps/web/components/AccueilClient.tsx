'use client';

// 4A — public home « Accueil ». Replica of the redesign Accueil (Studio - Directions, #4a), between
// the site header and footer, all in ONE centred column (owner: every section shares the same
// edges): « À la une » hero · main column (Reprendre la lecture, Sorties de la
// semaine, Œuvres populaires, Artistes populaires) + rail (Classement · cette semaine, Galerie du
// jour) · dark « Côté création » band. Every feed loads independently (F-h): one rejected feed never
// blanks its siblings; a transient failure keeps the skeleton and retries (DR-14 useFetchState).
// The old « ANNONCES » ribbon is gone — the redesign no longer draws it, and every announcement
// target (actualités) stays reachable from the header.
import * as api from '../lib/api';
import { useSession } from '../lib/session';
import { useFetchState } from '../lib/useFetchState';
import HeroCarousel from './HeroCarousel';
import ScheduledReleases from './ScheduledReleases';
import TopCreators, { artistsFromRanking, artistsFromTopCreators } from './TopCreators';
import CommunityBand from './CommunityBand';
import RankingSidebar from './RankingSidebar';
import ContinueReading from './accueil/ContinueReading';
import PopularWorks from './accueil/PopularWorks';
import GalleryOfTheDay from './accueil/GalleryOfTheDay';
import './accueil/accueil.css';

interface SectionState<T> {
  loading: boolean;
  error: boolean;
  data: T | null;
}

function useHomeSection<T>(fetcher: () => Promise<T>, deps: unknown[] = []): SectionState<T> {
  const { state, data } = useFetchState(fetcher, deps);
  return { loading: state === 'loading', error: state === 'error', data };
}

function Section<T>({
  state,
  skeletonHeight,
  render,
}: {
  state: SectionState<T>;
  skeletonHeight: number;
  render: (data: T) => React.ReactNode;
}) {
  if (state.loading) {
    return (
      <div
        role="status"
        aria-label="Chargement…"
        className="ep-skeleton-delayed"
        style={{ height: skeletonHeight, borderRadius: 4, background: 'var(--surface)', opacity: 0.6 }}
      />
    );
  }
  if (state.error) {
    return (
      <p role="alert" style={{ color: 'var(--red-text)', fontSize: 14, padding: '12px 0', fontWeight: 600, margin: 0 }}>
        Section indisponible. Veuillez réessayer plus tard.
      </p>
    );
  }
  return <>{render(state.data as T)}</>;
}

export default function AccueilClient() {
  const { account, loading: sessionLoading } = useSession();
  const viewer = sessionLoading ? 'pending' : (account?.id ?? null);

  const featured = useHomeSection(api.getFeatured);
  // Signed-in only feeds resolve to null for a visitor (and while the session is still loading).
  const history = useHomeSection(() => (account ? api.getReadingHistory(1) : Promise.resolve(null)), [viewer]);
  const releases = useHomeSection(api.getScheduledReleases);
  const popular = useHomeSection(() => api.getCatalog(new URLSearchParams()));
  const artists = useHomeSection(async () => {
    const ranked = await api.getRankingByCategory('createurs');
    // A young platform has no trending score yet: fall back to the home's top artist + scénariste.
    return ranked.length > 0 ? artistsFromRanking(ranked) : artistsFromTopCreators(await api.getTopCreators());
  });
  const ranking = useHomeSection(api.getTrending);
  const gallery = useHomeSection(() => api.getGallery(new URLSearchParams()));
  const band = useHomeSection(
    async () => {
      if (!account) return null;
      const [open, seekingIllustrator] = await Promise.all([
        api.getCallsBoard({ status: 'open' }),
        api.getCallsBoard({ status: 'open', role: 'dessinateur' }),
      ]);
      return { calls: open.items, missingIllustrators: seekingIllustrator.total };
    },
    [viewer],
  );

  return (
    <div className="acc-page">
      <h1 className="sr-only">Encre &amp; Plume, accueil</h1>
      <Section
        state={featured}
        skeletonHeight={450}
        render={(data) => <HeroCarousel slides={data} history={history.data?.items ?? []} />}
      />

      <div className="acc-body">
        <div className="acc-main">
          <Section
            state={history}
            skeletonHeight={98}
            render={(data) => (data ? <ContinueReading items={data.items} total={data.total} /> : null)}
          />
          <Section state={releases} skeletonHeight={260} render={(data) => (data.length > 0 ? <ScheduledReleases items={data} /> : null)} />
          <Section state={popular} skeletonHeight={130} render={(data) => <PopularWorks items={data.items} />} />
          <Section state={artists} skeletonHeight={200} render={(data) => (data.length > 0 ? <TopCreators artists={data} /> : null)} />
        </div>
        <aside className="acc-rail" aria-label="Classement et galerie">
          <Section state={ranking} skeletonHeight={420} render={(data) => <RankingSidebar items={data} />} />
          <Section state={gallery} skeletonHeight={260} render={(data) => <GalleryOfTheDay items={data.items} />} />
        </aside>
      </div>

      <Section state={band} skeletonHeight={300} render={(data) => <CommunityBand data={data} />} />
    </div>
  );
}
