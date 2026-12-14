// AD-4: a revoked work or illustration 404s on the anonymous server render. The API's session cookie is
// host-only, so the Next server never asks as the viewer: the segment's not-found page asks from the browser
// (credentials: 'include' in lib/api) and opens the page for its creators and the staff.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AccountSummary } from '@encre-et-plume/shared';

const params = vi.hoisted(() => ({ value: { slug: 'lames-de-brume', id: 'i1' } as Record<string, string> }));
const session = vi.hoisted(() => ({ value: { account: null as AccountSummary | null, loading: false } }));
vi.mock('next/navigation', () => ({ useParams: () => params.value, useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
vi.mock('../lib/session', () => ({ useSession: () => session.value }));
vi.mock('../lib/api', () => ({ getWork: vi.fn(), getIllustration: vi.fn() }));
vi.mock('../components/oeuvre/OeuvreClient', () => ({
  default: ({ slug, initialWork }: { slug: string; initialWork: { title: string } }) => <h1>{`${initialWork.title} (${slug})`}</h1>,
}));
vi.mock('../components/illustration/IllustrationClient', () => ({
  default: ({ id, initialIllustration }: { id: string; initialIllustration: { title: string } }) => <h1>{`${initialIllustration.title} (${id})`}</h1>,
}));

import * as api from '../lib/api';
import OeuvreNotFound from '../app/oeuvre/[slug]/not-found';
import IllustrationNotFound from '../app/illustration/[id]/not-found';

const member = { id: 'u1', role: 'utilisateur' } as AccountSummary;

beforeEach(() => {
  vi.mocked(api.getWork).mockReset();
  vi.mocked(api.getIllustration).mockReset();
  session.value = { account: null, loading: false };
});

describe('AD-4 not-found pages of a work and an illustration', () => {
  it('a visitor without a session gets the normal 404 at once, no fetch', () => {
    render(<OeuvreNotFound />);
    expect(screen.getByRole('heading', { name: 'Page introuvable' })).toBeInTheDocument();
    expect(api.getWork).not.toHaveBeenCalled();
  });

  it('waits for the session before deciding', () => {
    session.value = { account: null, loading: true };
    const { container } = render(<OeuvreNotFound />);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByText('Page introuvable')).not.toBeInTheDocument();
  });

  it('its creators and the staff get the revoked work, asked from the browser', async () => {
    session.value = { account: member, loading: false };
    vi.mocked(api.getWork).mockResolvedValue({ title: 'Lames de Brume' } as never);
    render(<OeuvreNotFound />);
    expect(await screen.findByRole('heading', { name: 'Lames de Brume (lames-de-brume)' })).toBeInTheDocument();
    expect(api.getWork).toHaveBeenCalledWith('lames-de-brume');
  });

  it('anyone else signed in still gets the 404', async () => {
    session.value = { account: member, loading: false };
    vi.mocked(api.getWork).mockRejectedValue({ statusCode: 404 });
    render(<OeuvreNotFound />);
    expect(await screen.findByRole('heading', { name: 'Page introuvable' })).toBeInTheDocument();
  });

  it('the same for an illustration (revoked, or private to its artist)', async () => {
    session.value = { account: member, loading: false };
    vi.mocked(api.getIllustration).mockResolvedValue({ title: 'Aube' } as never);
    render(<IllustrationNotFound />);
    expect(await screen.findByRole('heading', { name: 'Aube (i1)' })).toBeInTheDocument();
    expect(api.getIllustration).toHaveBeenCalledWith('i1');
  });
});
