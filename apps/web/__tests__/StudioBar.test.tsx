// Studio bar (redesign « La barre du studio est la même partout ») — CS-9: « Exporter » sits before « Publier ».
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../lib/api', () => ({ getMyProjects: vi.fn().mockResolvedValue({ items: [] }) }));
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

