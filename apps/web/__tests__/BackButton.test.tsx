// Owner 2026-12-14 — every detail page gets a « ‹ Retour … » that names where you came from and goes back
// through the browser history; arriving from outside it leads to the page's parent.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const back = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ back, push: vi.fn(), replace: vi.fn() }), usePathname: () => nav.path }));
const nav = vi.hoisted(() => ({ path: '/' }));

import BackButton from '../components/BackButton';
import { NavHistory, backLabel, previousPage } from '../lib/nav-history';

function visit(path: string) {
  nav.path = path;
  return render(<NavHistory />);
}

describe('backLabel', () => {
  it('names the page a URL points at', () => {
    expect(backLabel('/classement?category=mangas')).toBe('Retour au classement');
    expect(backLabel('/decouvrir')).toBe('Retour au catalogue');
    expect(backLabel('/')).toBe('Retour à l’accueil');
    expect(backLabel('/oeuvre/neon-sutra')).toBe('Retour à l’œuvre');
    expect(backLabel('/dr1-camille-roux')).toBe('Retour au profil');
    expect(backLabel('/connexion')).toBe('Retour');
  });
});

describe('NavHistory + BackButton', () => {
  beforeEach(() => {
    sessionStorage.clear();
    back.mockClear();
    window.history.pushState({}, '', '/'); // history.length > 1 in jsdom from here on
  });

  it('pushes on a new page, updates on a query change, pops on a browser back', () => {
    nav.path = '/classement';
    const view = render(<NavHistory />); // lives in the layout: one instance across navigations
    nav.path = '/oeuvre/neon-sutra';
    view.rerender(<NavHistory />);
    expect(previousPage()).toBe('/classement');
    window.dispatchEvent(new PopStateEvent('popstate'));
    nav.path = '/classement';
    view.rerender(<NavHistory />);
    expect(previousPage()).toBeNull(); // back at the first page: nothing before it
  });

  it('names the origin and goes back through the history', async () => {
    visit('/classement').unmount();
    visit('/oeuvre/neon-sutra');
    render(<BackButton fallbackHref="/decouvrir" fallbackLabel="Retour au catalogue" />);
    const link = await screen.findByRole('link', { name: '‹ Retour au classement' });
    await userEvent.click(link);
    expect(back).toHaveBeenCalled();
  });

  it('leads to the parent when the visit started on this page', async () => {
    visit('/oeuvre/neon-sutra');
    render(<BackButton fallbackHref="/decouvrir" fallbackLabel="Retour au catalogue" />);
    const link = screen.getByRole('link', { name: '‹ Retour au catalogue' });
    expect(link).toHaveAttribute('href', '/decouvrir'); // a plain link: no history step
  });
});
