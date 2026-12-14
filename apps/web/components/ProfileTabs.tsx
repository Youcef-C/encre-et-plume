'use client';

import { useState, useRef } from 'react';
import type { ProfileCollectionsResponse } from '@encre-et-plume/shared';
import type { FetchResult } from '../lib/useFetchState';
import PortfolioGrid from './PortfolioGrid';
import ProfileWorks from './ProfileWorks';

// F-4 / P8 — accessible tablist (arrow keys, Home/End) over the redesign's five profile sections.
// The F-5 portfolio has no tab of its own in the redesign: it sits in « Illustrations », under the
// published ones. The tab strip spans the page; the panel and the page's `aside` share the row
// below it, so the aside is passed in.
const TABS = ['Œuvres publiées', 'Illustrations', 'Collections', 'À propos', 'Avis'] as const;
export type ProfileTab = (typeof TABS)[number];

type Props = {
  slug: string;
  bio: string | null;
  /** DR-12 collections + standalone illustrations, fetched once by the page (tab counts + aside). */
  works: FetchResult<ProfileCollectionsResponse>;
  ownerName: string;
  /** Controlled tab (the ⋯ menu's « Voir les œuvres / collections »); uncontrolled when omitted. */
  tab?: ProfileTab;
  onTabChange?: (tab: ProfileTab) => void;
  aside?: React.ReactNode;
};

export default function ProfileTabs({ slug, bio, works, ownerName, tab, onTabChange, aside }: Props) {
  const [innerTab, setInnerTab] = useState<ProfileTab>('Œuvres publiées');
  const activeTab = tab ?? innerTab;
  const select = (t: ProfileTab) => {
    setInnerTab(t);
    onTabChange?.(t);
  };
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const counts: Partial<Record<ProfileTab, number>> = works.data
    ? { Illustrations: works.data.illustrations.length, Collections: works.data.collections.length }
    : {};

  function handleKeyDown(e: React.KeyboardEvent, idx: number) {
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    else return;
    e.preventDefault();
    select(TABS[next]);
    tabRefs.current[next]?.focus();
  }

  const idx = TABS.indexOf(activeTab);
  let panel: React.ReactNode;
  if (activeTab === 'Œuvres publiées') {
    panel = <ProfileWorks feed={works} view="all" ownerName={ownerName} onShowTab={select} />;
  } else if (activeTab === 'Illustrations') {
    panel = (
      <>
        <ProfileWorks feed={works} view="illustrations" ownerName={ownerName} />
        <section className="pp-sec" aria-labelledby="pp-portfolio-title">
          <div className="pp-sec-head">
            <h2 id="pp-portfolio-title" className="pp-sec-title">Portfolio</h2>
          </div>
          <PortfolioGrid slug={slug} />
        </section>
      </>
    );
  } else if (activeTab === 'Collections') {
    panel = <ProfileWorks feed={works} view="collections" ownerName={ownerName} />;
  } else if (activeTab === 'À propos') {
    panel = (
      <div className="pp-card" style={{ gap: 0 }}>
        {bio ? (
          <p style={{ fontSize: 14, lineHeight: 1.7, margin: 0, whiteSpace: 'pre-line' }}>{bio}</p>
        ) : (
          <p className="pp-empty">Aucune biographie pour l&apos;instant.</p>
        )}
      </div>
    );
  } else {
    panel = (
      <div className="pp-card" style={{ gap: 0 }}>
        <p className="pp-empty">À venir</p>
      </div>
    );
  }

  return (
    <>
      <div role="tablist" aria-label="Sections du profil" className="pp-tabs">
        {TABS.map((t, i) => {
          const isActive = t === activeTab;
          return (
            <button
              key={t}
              role="tab"
              id={`tab-${i}`}
              aria-selected={isActive}
              aria-controls={`tabpanel-${i}`}
              tabIndex={isActive ? 0 : -1}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              onKeyDown={(e) => handleKeyDown(e, i)}
              onClick={() => select(t)}
              type="button"
              className="pp-tab"
            >
              {t}
              {counts[t] !== undefined && <span className="pp-tab-count"> {counts[t]}</span>}
            </button>
          );
        })}
      </div>

      <div className="pp-body">
        {/* Panels render only when active — no dead fetches for the portfolio. */}
        <div id={`tabpanel-${idx}`} role="tabpanel" aria-labelledby={`tab-${idx}`} className="pp-main">
          {panel}
        </div>
        {aside}
      </div>
    </>
  );
}
