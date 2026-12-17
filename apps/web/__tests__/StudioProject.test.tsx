// Task 28 — the chapter rail now sits beside the Cases editor (/projet/[slug]/editeur/[pageId]), whose
// document belongs to ONE chapter. Picking another chapter there (rail or Studio bar) opens that chapter's
// first planche in Cases (its scenario when it has none) instead of a ?ch= the editor would snap back from.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProjectWorkspaceResponse } from '@encre-et-plume/shared';

const nav = vi.hoisted(() => {
  const push = vi.fn();
  const replace = vi.fn();
  return { pathname: '/projet/lames/editeur/p1', search: 'ch=1', push, replace, router: { push, replace } }; // stable router
});
vi.mock('next/navigation', () => ({
  useParams: () => ({ slug: 'lames' }),
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => nav.router,
}));
const session = vi.hoisted(() => ({ account: { id: 'me', displayName: 'Moi' }, loading: false })); // stable identity
vi.mock('../lib/session', () => ({ useSession: () => session }));
vi.mock('../components/studio/StudioBar', () => ({ default: () => null }));
vi.mock('../components/studio/ExportMenu', () => ({ default: () => null }));

const page = (id: string, chapterId: string, position: number) => ({ id, chapterId, position, stage: 'scenario', openCorrectionCount: 0 });
const workspace = {
  title: 'Lames',
  novel: null,
  chapters: [
    { id: 'c1', number: 1, title: null, targetPages: 8 },
    { id: 'c2', number: 2, title: null, targetPages: 8 },
    { id: 'c3', number: 3, title: null, targetPages: 8 },
  ],
  pages: [page('p1', 'c1', 0), page('p4', 'c2', 1), page('p3', 'c2', 0)],
  members: [],
  viewer: { isMember: true, isOwner: true, canWrite: true, canManage: true },
} as unknown as ProjectWorkspaceResponse;
vi.mock('../lib/api', () => ({ getProjectWorkspace: vi.fn(() => Promise.resolve(workspace)) }));

import StudioProject, { useStudioProject } from '../components/studio/StudioProject';

function Picker() {
  const { setChapterId } = useStudioProject();
  return (
    <>
      {['c1', 'c2', 'c3'].map((id) => (
        <button key={id} type="button" onClick={() => setChapterId(id)}>
          {id}
        </button>
      ))}
    </>
  );
}

describe('StudioProject chapter switch on the Cases editor (task 28)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nav.pathname = '/projet/lames/editeur/p1';
    nav.search = 'ch=1';
  });

  it('opens the picked chapter’s first planche, or its scenario when it has none', async () => {
    render(
      <StudioProject>
        <Picker />
      </StudioProject>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'c2' }));
    expect(nav.push).toHaveBeenCalledWith('/projet/lames/editeur/p3?ch=2'); // first in reading order
    await userEvent.click(screen.getByRole('button', { name: 'c3' }));
    expect(nav.push).toHaveBeenCalledWith('/projet/lames?tab=scenario&ch=3');
    // The planche's own chapter only syncs the URL (a deep link without ?ch=).
    await userEvent.click(screen.getByRole('button', { name: 'c1' }));
    expect(nav.replace).toHaveBeenCalledWith('/projet/lames/editeur/p1?ch=1', { scroll: false });
    expect(nav.push).toHaveBeenCalledTimes(2);
  });

  it('elsewhere in the Studio a chapter switch stays a ?ch= change', async () => {
    nav.pathname = '/projet/lames';
    nav.search = 'tab=scenario&ch=1';
    render(
      <StudioProject>
        <Picker />
      </StudioProject>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'c2' }));
    expect(nav.replace).toHaveBeenCalledWith('/projet/lames?tab=scenario&ch=2', { scroll: false });
    expect(nav.push).not.toHaveBeenCalled();
  });
});
