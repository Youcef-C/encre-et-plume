// Owner 2026-12-14 — the chapter list is a left panel on every Studio tab, collapsible; the collapsed
// strip keeps a numbered button per chapter, and the state is remembered.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProjectWorkspaceResponse } from '@encre-et-plume/shared';

vi.mock('../lib/api', () => ({ createChapter: vi.fn().mockResolvedValue({ id: 'c4', number: 3 }) }));
const setChapterId = vi.fn();
const reload = vi.fn();
const chapters = [
  { id: 'c1', number: 1, title: 'Le port', status: 'published', plancheCount: 0, targetPages: 8, progressPct: 0 },
  { id: 'c2', number: 2, title: 'La rencontre', status: 'draft', plancheCount: 0, targetPages: 18, progressPct: 0 },
];
const workspace = {
  chapters,
  pages: [],
  members: [],
  viewer: { isMember: true, isOwner: true, canWrite: true, canManage: true },
} as unknown as ProjectWorkspaceResponse;
vi.mock('../components/studio/StudioProject', () => ({
  useStudioProject: () => ({ slug: 'lame-de-fond', workspace, reload, chapter: chapters[1], setChapterId }),
}));

import * as api from '../lib/api';
import ChapterRail from '../components/studio/ChapterRail';

describe('ChapterRail (every Studio tab)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('lists the chapters, marks the current one and switches chapter on click', async () => {
    render(<ChapterRail />);
    const current = screen.getByRole('button', { name: /Ch\. 2 La rencontre/ });
    expect(current).toHaveAttribute('aria-current', 'true');
    await userEvent.click(screen.getByRole('button', { name: /Ch\. 1 Le port/ }));
    expect(setChapterId).toHaveBeenCalledWith('c1');
    expect(screen.getByRole('link', { name: 'Ouvrir le scénario' })).toHaveAttribute('href', '/projet/lame-de-fond?tab=scenario&ch=2');
  });

  it('collapses to a numbered strip and expands back, remembering the choice', async () => {
    const { container, unmount } = render(<ChapterRail />);
    await userEvent.click(screen.getByRole('button', { name: 'Replier la liste des chapitres' }));
    expect(container.querySelector('aside')).toHaveClass('is-collapsed');
    expect(localStorage.getItem('ep-studio-rail-collapsed')).toBe('1');
    // The strip still switches chapter.
    await userEvent.click(screen.getByRole('button', { name: 'Ch. 1, Le port' }));
    expect(setChapterId).toHaveBeenCalledWith('c1');
    expect(screen.getByRole('button', { name: 'Ch. 2, La rencontre' })).toHaveAttribute('aria-current', 'true');

    unmount(); // another tab / a later visit opens it collapsed
    const again = render(<ChapterRail />);
    expect(again.container.querySelector('aside')).toHaveClass('is-collapsed');
    await userEvent.click(screen.getByRole('button', { name: 'Afficher la liste des chapitres' }));
    expect(again.container.querySelector('aside')).not.toHaveClass('is-collapsed');
    expect(localStorage.getItem('ep-studio-rail-collapsed')).toBe('0');
  });

  it('creates a chapter and moves to it; the scenario card can be left out', async () => {
    render(<ChapterRail showScenarioCard={false} />);
    expect(screen.queryByRole('link', { name: 'Ouvrir le scénario' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '＋ Nouveau chapitre' }));
    expect(api.createChapter).toHaveBeenCalledWith('lame-de-fond', {});
    expect(reload).toHaveBeenCalled();
    // The workspace in hand predates the new chapter (reload is async): its number goes along so the
    // selection does not depend on the reload having landed.
    expect(setChapterId).toHaveBeenCalledWith('c4', 3);
  });
});
