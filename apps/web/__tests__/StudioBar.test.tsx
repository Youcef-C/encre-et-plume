// Studio bar (redesign « La barre du studio est la même partout ») — CS-9: « Exporter » sits before « Publier ».
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../lib/api', () => ({
  getMyProjects: vi.fn().mockResolvedValue({ items: [{ id: 'p1', title: 'Lame de fond', slug: 'lame-de-fond', kind: 'project' }] }),
}));
vi.mock('../lib/messaging', () => ({ useMessaging: () => ({ toggleWidget: vi.fn(), panelState: 'closed', totalUnread: 0 }) }));
vi.mock('../components/AccountMenu', () => ({ default: () => <button type="button">Menu du compte</button> }));

import StudioBar from '../components/studio/StudioBar';

describe('StudioBar', () => {
  it('draws the project’s « Exporter » control right before « Publier »', () => {
    render(
      <StudioBar
        kind="project"
        slug="lame-de-fond"
        title="Lame de fond"
        chapters={[]}
        chapterId={null}
        onChapterChange={vi.fn()}
        members={[]}
        exporter={<button type="button">Exporter</button>}
      />,
    );
    const exporter = screen.getByRole('button', { name: 'Exporter' });
    const publier = screen.getByRole('link', { name: 'Publier' });
    expect(exporter.compareDocumentPosition(publier) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the « Projets » picker rows share the menu-item class, whose hover paints --surface2 (not the panel fill)', async () => {
    render(<StudioBar kind="projects" />);
    await userEvent.setup().click(screen.getByRole('button', { name: /Tous les projets/ }));
    expect(await screen.findByRole('menuitem', { name: 'Lame de fond' })).toHaveClass('ep-menu-item');
    expect(screen.getByRole('menuitem', { name: 'Lame de fond' })).not.toHaveStyle({ background: 'none' });
    const css = readFileSync(join(__dirname, '../app/globals.css'), 'utf8');
    expect(css).toMatch(/\.ep-menu-item:hover[^{]*,[^{]*\.ep-option\[data-active='true'\][^{]*\{\s*background: var\(--menu-hover\);/);
    expect(css).toMatch(/\.ep-option:focus-visible/);
    expect(css).toMatch(/:not\(\[aria-disabled='true'\]\)/); // disabled rows stay flat
    expect(css).toMatch(/--menu-hover: var\(--chip\)/);
    // The generic hover/focus rule must never reach a danger row (it keeps its red fill + white label).
    const generic = css.match(/(\.ep-menu-item:hover[^{]*)\{\s*background: var\(--menu-hover\)/)![1];
    for (const sel of generic.split(',').filter((x) => x.includes('.ep-menu-item'))) expect(sel).toContain(':not(.ep-menu-item--danger)');
    expect(css).toMatch(/\.ep-menu-item--danger:hover,\s*\.ep-menu-item--danger:focus-visible\s*\{\s*background: var\(--danger\)/);
    expect(css).toMatch(/--menu-hover: #36363a/);
  });

  it('computed style: a hovered danger row is not matched by the generic hover rule', () => {
    const css = readFileSync(join(__dirname, '../app/globals.css'), 'utf8');
    const rules = [...css.matchAll(/([^{}]*\.ep-menu-item[^{}]*)\{[^}]*background: var\(--(menu-hover|danger)\)/g)];
    const row = document.createElement('button');
    row.className = 'ep-menu-item ep-menu-item--danger';
    document.body.appendChild(row);
    const hits = (sel: string) => sel.split(',').some((part) => { try { return row.matches(part.trim().replace(/:hover|:focus-visible/g, '')); } catch { return false; } });
    const generic = rules.filter((m) => m[2] === 'menu-hover' && hits(m[1]));
    expect(generic).toHaveLength(0);
    expect(rules.some((m) => m[2] === 'danger' && hits(m[1]))).toBe(true);
    row.remove();
  });

  // Owner 2026-12-17: « Retour au site » sits right left of the account menu, not after it.
  it('places « Retour au site » immediately before the account menu', () => {
    render(
      <StudioBar kind="project" slug="lame-de-fond" title="Lame de fond" chapters={[]} chapterId={null} onChapterChange={vi.fn()} members={[]} />,
    );
    const back = screen.getByRole('link', { name: /Retour au site/ });
    const account = screen.getByRole('button', { name: 'Menu du compte' });
    expect(back.nextElementSibling).toBe(account);
  });
});

