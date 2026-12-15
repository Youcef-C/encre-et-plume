import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { ReadingHistoryEntry, ReadingHistoryResponse } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

const replace = vi.fn();
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace, push }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('../lib/api', () => ({ getReadingHistory: vi.fn() }));

import * as api from '../lib/api';
import ReprendreClient, { sortEntries } from '../components/accueil/ReprendreClient';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

const e = (slug: string, title: string, chapterNumber: number, page: number, totalPages = 20): ReadingHistoryEntry => ({
  workSlug: slug, workTitle: title, chapterNumber, chapterTitle: null, page, totalPages, updatedAt: '2026-12-10T00:00:00.000Z',
});
const items = [e('vertige', 'Vertige', 1, 8), e('onibi', 'Onibi', 9, 14), e('aube', 'Aube', 3, 2)];
const res = (over: Partial<ReadingHistoryResponse> = {}): ReadingHistoryResponse => ({ items, total: 3, page: 1, pageSize: 20, totalPages: 1, ...over });

function renderPage(account: { id: string } | null) {
  return render(
    <SessionContext.Provider value={{ account: account as never, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <ReprendreClient />
    </SessionContext.Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getReadingHistory).mockResolvedValue(res());
});

describe('ReprendreClient (P26)', () => {
  it('sends a visitor to sign-in and back', () => {
    renderPage(null);
    expect(replace).toHaveBeenCalledWith('/connexion?next=/reprendre');
    expect(api.getReadingHistory).not.toHaveBeenCalled();
  });

  it('lists every series in progress with its place and a « Reprendre » into the reader', async () => {
    renderPage({ id: 'u1' });
    const list = await screen.findByRole('list', { name: 'Lectures en cours' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(within(list).getByText(partsText('Ch. 9 planche 14 / 20'))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reprendre Onibi' })).toHaveAttribute('href', '/lecteur/onibi?chapitre=9&page=14');
    expect(screen.getByText('En cours').textContent).toContain('3');
    // « Reprendre tout de suite » = the most recent entry.
    expect(screen.getByRole('link', { name: 'Ouvrir le lecteur' })).toHaveAttribute('href', '/lecteur/vertige?chapitre=1&page=8');
  });

  it('offers « Voir les N séries en cours » only while pages remain', async () => {
    vi.mocked(api.getReadingHistory).mockResolvedValue(res({ total: 25, totalPages: 2 }));
    renderPage({ id: 'u1' });
    expect(await screen.findByRole('button', { name: 'Voir les 25 séries en cours' })).toBeInTheDocument();
  });

  it('shows an empty state when nothing is in progress', async () => {
    vi.mocked(api.getReadingHistory).mockResolvedValue(res({ items: [], total: 0, totalPages: 0 }));
    renderPage({ id: 'u1' });
    expect(await screen.findByText("Rien en cours pour l'instant.")).toBeInTheDocument();
  });
});

describe('sortEntries', () => {
  it('keeps the API order for « dernière lecture »', () => {
    expect(sortEntries(items, 'recent').map((i) => i.workSlug)).toEqual(['vertige', 'onibi', 'aube']);
  });
  it('orders by chapter then page share for « le plus / le moins avancé »', () => {
    expect(sortEntries(items, 'plus').map((i) => i.workSlug)).toEqual(['onibi', 'aube', 'vertige']);
    expect(sortEntries(items, 'moins').map((i) => i.workSlug)).toEqual(['vertige', 'aube', 'onibi']);
  });
  it('sorts titles alphabetically in French', () => {
    expect(sortEntries(items, 'alpha').map((i) => i.workTitle)).toEqual(['Aube', 'Onibi', 'Vertige']);
  });
});
