// Task 23: one side panel for every staff space. StaffShell is the frame (eyebrow, h1, sections, extra links, content);
// StaffSpaceShell picks the sections and title per space and role; the three layouts use it.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UserRole } from '@encre-et-plume/shared';

let role: UserRole = 'admin';
let path = '/espace-editeur/talents';
vi.mock('next/navigation', () => ({ usePathname: () => path }));
vi.mock('../lib/role', () => ({ useEffectiveRole: () => ({ effectiveRole: role }) }));
const api = vi.hoisted(() => ({
  getAdminReportCounts: vi.fn(),
  getAdminEditorAccountCounts: vi.fn(),
  getAdminContestCounts: vi.fn(),
}));
vi.mock('../lib/api', () => api);
vi.mock('../components/StaffGate', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../components/espace-editeur/EditorGate', () => ({ default: ({ children }: { children: React.ReactNode }) => <div data-testid="editor-gate">{children}</div> }));

import StaffShell from '../components/staff/StaffShell';
import AdminLayout from '../app/admin/layout';
import ModerationLayout from '../app/espace-redaction/layout';
import EditorLayout from '../app/espace-editeur/layout';

beforeEach(() => {
  role = 'admin';
  path = '/espace-editeur/talents';
  api.getAdminReportCounts.mockReset().mockResolvedValue({ a_traiter: 3 });
  api.getAdminEditorAccountCounts.mockReset().mockResolvedValue({ pending: 2 });
  api.getAdminContestCounts.mockReset().mockResolvedValue({ pending: 0 });
});

const SECTIONS = [
  { href: '/espace-editeur', label: "Vue d'ensemble" },
  { href: '/espace-editeur/talents', label: 'Talents' },
  { href: '/espace-editeur/shortlist', label: 'Shortlist' },
];
const links = (nav: HTMLElement) => within(nav).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')]);

describe('StaffShell', () => {
  it('renders the eyebrow, the h1, the sections and the content full width', () => {
    const { container } = render(
      <StaffShell eyebrow="Espace édition" title="Édition" navLabel="Sections de test" sections={SECTIONS}>
        contenu
      </StaffShell>,
    );
    expect(screen.getByText('Espace édition')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Édition' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Sections de test' });
    expect(links(nav)).toEqual(SECTIONS.map((s) => [s.label, s.href]));
    const shell = container.querySelector('.adm-shell') as HTMLElement;
    expect(shell.querySelector('.adm-side')).toContainElement(nav);
    expect(shell.querySelector('.adm-content')).toHaveTextContent('contenu');
  });

  it('marks only the most specific section current: an overview at the space root is not current on its sub-pages', () => {
    render(<StaffShell eyebrow="E" title="T" navLabel="N" sections={SECTIONS}>x</StaffShell>);
    expect(screen.getByRole('link', { name: 'Talents' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: "Vue d'ensemble" })).not.toHaveAttribute('aria-current');
    path = '/espace-editeur';
    render(<StaffShell eyebrow="E" title="T" navLabel="N2" sections={SECTIONS}>x</StaffShell>);
    const nav = screen.getByRole('navigation', { name: 'N2' });
    expect(within(nav).getByRole('link', { name: "Vue d'ensemble" })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Talents' })).not.toHaveAttribute('aria-current');
  });

  it('the « Sections » disclosure names the current section and opens the list (below 1024px)', async () => {
    render(<StaffShell eyebrow="E" title="T" navLabel="N" sections={SECTIONS}>x</StaffShell>);
    const toggle = screen.getByRole('button', { name: 'Sections : Talents' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.setup().click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('navigation', { name: 'N' })).toHaveAttribute('data-open', 'true');
  });

  it('lists the extra links after the sections, never as the current page', () => {
    path = '/admin';
    render(
      <StaffShell eyebrow="E" title="T" navLabel="N" sections={SECTIONS} extraLinks={[{ href: '/admin', label: "Retour à l'administration" }]}>
        x
      </StaffShell>,
    );
    const nav = screen.getByRole('navigation', { name: 'N' });
    expect(links(nav).at(-1)).toEqual(["Retour à l'administration", '/admin']);
    expect(within(nav).getByRole('link', { name: "Retour à l'administration" })).not.toHaveAttribute('aria-current');
  });

  it('every row, the cross-space links included, takes the shared row hover; the current row keeps its ink fill', () => {
    render(
      <StaffShell eyebrow="E" title="T" navLabel="N" sections={SECTIONS} extraLinks={[{ href: '/admin', label: "Retour à l'administration" }]}>
        x
      </StaffShell>,
    );
    for (const a of within(screen.getByRole('navigation', { name: 'N' })).getAllByRole('link')) expect(a).toHaveClass('adm-nav-link');
    // jsdom does not apply :hover, so the rule itself is asserted: the shared --menu-hover row tint on hover and keyboard
    // focus, never on the aria-current row, with the pointer cursor.
    const css = readFileSync(join(__dirname, '../components/staff/staff-shell.css'), 'utf8');
    expect(css).toMatch(/\.adm-nav-link:not\(\[aria-current="page"\]\):hover,\s*\.adm-nav-link:not\(\[aria-current="page"\]\):focus-visible\s*\{\s*background: var\(--menu-hover\);/);
    expect(css).toMatch(/\.adm-nav-link \{[^}]*cursor: pointer;/);
    // T23 #6: inside the full-width shell a publisher page is not capped at 1280px (it drifted from the admin pages).
    expect(css).toMatch(/\.adm-content \.ed-root \{ max-width: none !important; \}/);
    expect(css).toMatch(/\.adm-nav-link\[aria-current="page"\] \{ background: var\(--ink\); color: var\(--paper\); \}/);
  });

  it('fetches a pending count only for a badged section', async () => {
    render(<StaffShell eyebrow="E" title="T" navLabel="N" sections={SECTIONS}>x</StaffShell>);
    expect(api.getAdminReportCounts).not.toHaveBeenCalled();
    expect(api.getAdminContestCounts).not.toHaveBeenCalled();
    render(
      <StaffShell eyebrow="E" title="T" navLabel="N2" sections={[{ href: '/admin/signalements', label: 'Signalements', badge: 'reports', queueHref: '/admin/signalements?status=a_traiter' }]}>
        x
      </StaffShell>,
    );
    const link = await screen.findByRole('link', { name: 'Signalements 3 à traiter' });
    // Owner 2026-12-17: the panel's counts use the app's red square badge (CountBadge), like the account menu.
    const badge = within(link).getByRole('img', { name: '3 à traiter' });
    expect(badge).toHaveTextContent(/^3$/);
    expect(badge).toHaveStyle({ background: 'var(--accent)', color: '#fff', borderRadius: '4px' });
    expect(link).toHaveAttribute('href', '/admin/signalements?status=a_traiter');
  });
});

describe('the three staff layouts', () => {
  it('/admin as an admin: « Administration », every section, then the other spaces', async () => {
    path = '/admin/utilisateurs';
    render(<AdminLayout>contenu</AdminLayout>);
    expect(screen.getByRole('heading', { level: 1, name: 'Administration' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Sections de l’administration' });
    expect(within(nav).getByRole('link', { name: 'Utilisateurs' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: "Files d'attente" })).toBeInTheDocument();
    expect(links(nav).slice(-2)).toEqual([
      ['Espace édition', '/espace-editeur'],
      ['Espace modération', '/espace-redaction'],
    ]);
    expect(within(nav).queryByRole('link', { name: "Retour à l'administration" })).toBeNull();
    await screen.findByRole('link', { name: /Signalements 3/ });
  });

  it('/admin as a maintainer: the moderation panel (« Modération », Accueil first, no admin-only section, no other space)', async () => {
    role = 'maintainer';
    path = '/admin/signalements';
    render(<AdminLayout>contenu</AdminLayout>);
    expect(screen.getByRole('heading', { level: 1, name: 'Modération' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Sections de la modération' });
    expect(links(nav)[0]).toEqual(['Accueil', '/espace-redaction']);
    expect(within(nav).queryByRole('link', { name: 'Utilisateurs' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Finances' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Espace édition' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: "Retour à l'administration" })).toBeNull();
    expect(await within(nav).findByRole('link', { name: /Signalements 3/ })).toHaveAttribute('aria-current', 'page');
  });

  it('/espace-redaction reads as the same moderation space; an admin also gets the way back', async () => {
    role = 'maintainer';
    path = '/espace-redaction';
    const { unmount } = render(<ModerationLayout>bureau</ModerationLayout>);
    expect(screen.getByRole('heading', { level: 1, name: 'Modération' })).toBeInTheDocument();
    let nav = screen.getByRole('navigation', { name: 'Sections de la modération' });
    const maintainerLinks = links(nav);
    expect(maintainerLinks.slice(0, 4).map(([l]) => l)).toEqual(['Accueil', 'Signalements', 'Assistance', 'Appels de sanctions']);
    expect(within(nav).getByRole('link', { name: 'Accueil' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('bureau')).toBeInTheDocument();
    await within(nav).findByRole('link', { name: /Signalements 3/ });
    unmount();

    role = 'admin';
    render(<ModerationLayout>bureau</ModerationLayout>);
    nav = screen.getByRole('navigation', { name: 'Sections de la modération' });
    expect(within(nav).queryByRole('link', { name: 'Utilisateurs' })).toBeNull();
    expect(links(nav).at(-1)).toEqual(["Retour à l'administration", '/admin']);
    await within(nav).findByRole('link', { name: /Signalements 3/ });
  });

  it('/espace-editeur: gated by EditorGate, « Édition » under « Espace édition » with its eight sections (Task 35: « Ma maison » after « Contrats »); an admin gets the way back', () => {
    role = 'editor';
    path = '/espace-editeur/contrats';
    const { unmount } = render(<EditorLayout>page</EditorLayout>);
    expect(screen.getByTestId('editor-gate')).toContainElement(screen.getByRole('heading', { level: 1, name: 'Édition' }));
    expect(screen.getByText('Espace édition', { selector: '.ep-eyebrow' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Sections de l’espace édition' });
    expect(links(nav)).toEqual([
      ["Vue d'ensemble", '/espace-editeur'],
      ['Talents', '/espace-editeur/talents'],
      ['Shortlist', '/espace-editeur/shortlist'],
      ['Tendances', '/espace-editeur/tendances'],
      ['Concours', '/espace-editeur/concours'],
      ['Actualités', '/espace-editeur/actualites'],
      ['Contrats', '/espace-editeur/contrats'],
      ['Ma maison', '/espace-editeur/maison'],
    ]);
    expect(within(nav).getByRole('link', { name: 'Contrats' })).toHaveAttribute('aria-current', 'page');
    expect(api.getAdminReportCounts).not.toHaveBeenCalled();
    unmount();

    role = 'admin';
    render(<EditorLayout>page</EditorLayout>);
    expect(links(screen.getByRole('navigation', { name: 'Sections de l’espace édition' })).at(-1)).toEqual(["Retour à l'administration", '/admin']);
  });
});
