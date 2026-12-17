'use client';

// The chapter list on the left of EVERY Studio tab (owner 2026-12-14 — it used to live inside Planches
// only). Collapsible: the collapsed strip keeps one numbered button per chapter, so switching chapter
// never needs it reopened. Width (drag) and collapsed state are remembered across tabs and visits.
// Planche-based projects only: a novel's « Chapitres » tab IS its chapter list.
import { useState } from 'react';
import Link from 'next/link';
import { chapterPageNumbers } from '@encre-et-plume/shared';
import Parts from '../Parts';
import { CollapseLeftIcon, CollapseRightIcon } from '../icons';
import { createChapter } from '../../lib/api';
import { Splitter, usePanelSize } from './Resizable';
import { useStudioProject } from './StudioProject';
import './planches.css';

const pad = (n: number) => String(n).padStart(2, '0');
const COLLAPSED_KEY = 'ep-studio-rail-collapsed';

function readCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export default function ChapterRail({ showScenarioCard = true }: { showScenarioCard?: boolean }) {
  const { slug, workspace, reload, chapter, setChapterId } = useStudioProject();
  const rail = usePanelSize('planches-rail', 206, 160, 420);
  const [collapsed, setCollapsedRaw] = useState(readCollapsed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chapters = [...workspace.chapters].sort((a, b) => a.number - b.number);
  const canWrite = workspace.viewer.canWrite;

  const setCollapsed = (next: boolean) => {
    setCollapsedRaw(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      /* private mode — the state still holds for this visit */
    }
  };

  async function newChapter() {
    setBusy(true);
    setError(null);
    try {
      const created = await createChapter(slug, {});
      reload();
      setChapterId(created.id, created.number);
    } catch {
      setError('Le chapitre n’a pas pu être créé. Réessaie.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside
      className={`ep-planches-rail${collapsed ? ' is-collapsed' : ''}`}
      aria-label="Chapitres"
      style={{ '--planches-rail': `${rail.size}px` } as React.CSSProperties}
    >
      {!collapsed && <Splitter {...rail} edge="end" label="Redimensionner la liste des chapitres" minViewport={901} />}

      {/* Collapsed strip (desktop only): expand + one numbered button per chapter. */}
      <div className="ep-planches-rail-mini">
        <button
          type="button"
          className="ep-planches-rail-toggle"
          aria-expanded={false}
          aria-label="Afficher la liste des chapitres"
          title="Afficher la liste des chapitres"
          onClick={() => setCollapsed(false)}
        >
          <CollapseRightIcon size={16} />
        </button>
        {chapters.map((c) => (
          <button
            key={c.id}
            type="button"
            className="ep-planches-rail-mini-item"
            aria-current={c.id === chapter?.id ? 'true' : undefined}
            aria-label={c.title ? `Ch. ${c.number}, ${c.title}` : `Ch. ${c.number}`}
            title={c.title ? `Ch. ${c.number}, ${c.title}` : `Ch. ${c.number}`}
            onClick={() => setChapterId(c.id)}
          >
            {c.number}
          </button>
        ))}
      </div>

      {/* Full list. */}
      <div className="ep-planches-rail-full">
        <div className="ep-planches-rail-head">
          <span>Chapitres</span>
          <button
            type="button"
            className="ep-planches-rail-toggle"
            aria-expanded
            aria-label="Replier la liste des chapitres"
            title="Replier la liste des chapitres"
            onClick={() => setCollapsed(true)}
          >
            <CollapseLeftIcon size={16} />
          </button>
        </div>
        <nav className="ep-planches-rail-list">
          {chapters.map((c) => {
            const pages = workspace.pages.filter((p) => p.chapterId === c.id);
            const done = pages.filter((p) => p.stage === 'valide').length;
            const total = Math.max(c.targetPages ?? 0, chapterPageNumbers(pages).at(-1)?.to ?? 0);
            const pct = total ? Math.round((done / total) * 100) : 0;
            return (
              <button
                key={c.id}
                type="button"
                className="ep-planches-rail-item"
                aria-current={c.id === chapter?.id ? 'true' : undefined}
                onClick={() => setChapterId(c.id)}
              >
                <span className="ep-planches-rail-line">
                  <span>
                    <Parts items={[`Ch. ${c.number}`, c.title]} />
                  </span>
                  <span>
                    {pad(done)}/{pad(total)}
                  </span>
                </span>
                <span className="ep-planches-rail-bar">
                  <span style={{ width: `${pct}%`, background: pct === 100 ? 'var(--ink)' : 'var(--red)' }} />
                </span>
              </button>
            );
          })}
        </nav>
        {canWrite && (
          <button type="button" className="ep-planches-rail-new" disabled={busy} onClick={() => void newChapter()}>
            ＋ Nouveau chapitre
          </button>
        )}
        {error && (
          <p role="alert" className="ep-planches-rail-error">
            {error}
          </p>
        )}
        <div style={{ flex: 1 }} />
        {showScenarioCard && chapter && (
          <div className="ep-planches-rail-card">
            <div className="ep-label" style={{ margin: 0 }}>
              Scénario du chapitre
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.45 }}>
              Le texte continu du Ch. {chapter.number}, avant tout découpage.
            </div>
            <Link href={`/projet/${slug}?tab=scenario&ch=${chapter.number}`} className="ep-planches-rail-open">
              Ouvrir le scénario
            </Link>
          </div>
        )}
      </div>
    </aside>
  );
}
