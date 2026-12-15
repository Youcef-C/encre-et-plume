import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PARTNER_AVAILABILITIES } from '@encre-et-plume/shared';
import type { AccountSummary, ProfileResponse } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

// ProfileActions (rendered for visitors) uses next/navigation's useRouter (MC-3 invite gating).
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

vi.mock('../lib/api', () => ({
  getProfile: vi.fn(),
  getMyProjects: vi.fn().mockResolvedValue({ items: [] }),
  createInvitation: vi.fn(),
  getProfilePortfolio: vi.fn().mockResolvedValue([]),
  // P8: the page fetches the DR-12 works once (tab counts + aside « Œuvres »).
  getProfileCollections: vi.fn().mockResolvedValue({ collections: [], illustrations: [] }),
  updateMyProfile: vi.fn().mockResolvedValue({}),
  signup: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  getMe: vi.fn(),
  // F-10 media functions (used by UploadControl + ProfilePageClient avatar flow)
  requestUpload: vi.fn(),
  finalizeMedia: vi.fn(),
  getMedia: vi.fn(),
  setAvatar: vi.fn().mockResolvedValue({}),
  buildSrcSet: vi.fn().mockReturnValue(''),
  // F-10 delete avatar
  deleteAvatar: vi.fn().mockResolvedValue({ avatar: null }),
  banUser: vi.fn().mockResolvedValue(undefined),
}));

// Stub AvatarCropModal so no canvas/react-easy-crop needed here
vi.mock('../components/AvatarCropModal', () => ({
  default: () => <div data-testid="avatar-crop-modal" />,
}));

// Stub UploadControl — captures onBusyChange (save-button tests) and currentUrl (FE-15 side preview).
let capturedOnBusyChange: ((busy: boolean) => void) | undefined;
let capturedCurrentUrl: string | null | undefined;
vi.mock('../components/UploadControl', () => ({
  default: ({
    label,
    onBusyChange,
    currentUrl,
  }: {
    label: string;
    onBusyChange?: (busy: boolean) => void;
    currentUrl?: string | null;
  }) => {
    capturedOnBusyChange = onBusyChange;
    capturedCurrentUrl = currentUrl;
    return (
      <div>
        <div>{label}</div>
        <div>Glissez une image ou cliquez pour choisir</div>
        {currentUrl && <img src={currentUrl} alt={label} />}
      </div>
    );
  },
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import { getProfile, updateMyProfile, deleteAvatar, banUser } from '../lib/api';
import ProfilePageClient from '../components/ProfilePageClient';

const mockProfile: ProfileResponse = {
  userId: 'yuki-1',
  slug: 'yuki-moreau',
  displayName: 'Yuki Moreau',
  avatar: null,
  coverImage: null,
  roleLine: 'encre & screentone',
  specialty: 'encre & screentone',
  city: 'Lyon, FR',
  bio: 'Ma biographie.',
  seeking: {
    active: true,
    targetRole: 'scénariste',
    genres: ['Seinen', 'Thriller'],
    projectLength: 'projet long',
    text: 'Cherche actuellement une personne au scénario : Seinen / Thriller, projet long',
  },
  tags: ['Seinen', 'Thriller'],
  counters: { followers: 0, likes: 0, works: 0, supporters: 0 },
  country: 'FR',
  region: 'Bretagne',
  creatorRoles: ['dessinateur'],
  availability: 'ouvert',
  viewerHasBlocked: false,
  blockedByTarget: false,
  connectionState: 'none',
  viewerIsFollowing: false,
};

const mockAccount: AccountSummary = {
  id: 'a1',
  displayName: 'Yuki Moreau',
  email: 'yuki@example.com',
  role: 'utilisateur',
  verified: false,
  emailVerified: true,
  slug: 'yuki-moreau',
  avatar: null,
  createdAt: new Date().toISOString(),
  preferences: { theme: 'system', dmPolicy: 'requests' },
  needsCguReconsent: false,
  onboarded: false,
  isAdult: true,
};

function renderProfile(slug: string, account: AccountSummary | null = null) {
  return render(
    <SessionContext.Provider
      value={{ account, loading: false, refresh: vi.fn(), logout: vi.fn() }}
    >
      <ProfilePageClient slug={slug} />
    </SessionContext.Provider>
  );
}

// OnBrandSelect is a combobox listbox (§8): open the "Pays" trigger, then click the country option.
async function pickCountry(user: ReturnType<typeof userEvent.setup>, optionLabel: string) {
  await user.click(screen.getByLabelText('Pays'));
  await user.click(screen.getByRole('option', { name: optionLabel }));
}

beforeEach(() => {
  capturedOnBusyChange = undefined;
});

describe('ProfilePageClient — AD-6 ban entry point', () => {
  beforeEach(() => vi.mocked(getProfile).mockResolvedValue(mockProfile));

  it('an admin sees « Sanctionner ce compte » (accessible name contains the visible text) and bans with the profil context', async () => {
    const user = userEvent.setup();
    renderProfile(mockProfile.slug, { ...mockAccount, id: 'admin-1', slug: 'admin', role: 'admin' });
    const button = await screen.findByRole('button', { name: /Sanctionner ce compte/ });
    expect(button).toHaveAccessibleName(expect.stringContaining('Sanctionner ce compte'));
    await user.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Sanctionner ce compte' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Niveau de sanction' }));
    await user.click(await screen.findByRole('option', { name: 'Bannissement définitif' }));
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Harcèlement');
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    await waitFor(() => expect(banUser).toHaveBeenCalledWith(mockProfile.userId, expect.objectContaining({ reason: 'Harcèlement', sourceContext: 'profil', sourceId: mockProfile.userId })));
  });

  it('nobody else sees it: members, the rédaction, visitors', async () => {
    for (const account of [{ ...mockAccount, id: 'x1', slug: 'x1' }, { ...mockAccount, id: 'x2', slug: 'x2', role: 'maintainer' as const }, null]) {
      const { unmount } = renderProfile(mockProfile.slug, account);
      await screen.findByText(mockProfile.displayName, { exact: false });
      expect(screen.queryByRole('button', { name: /Sanctionner ce compte/ })).not.toBeInTheDocument();
      unmount();
    }
  });
});

describe('ProfilePageClient — loading', () => {
  it('shows loading state initially', () => {
    vi.mocked(getProfile).mockReturnValue(new Promise(() => {}));
    renderProfile('yuki-moreau');
    expect(screen.getByRole('status')).toBeInTheDocument();
  });
});

// F-24 FE-6: the server wrapper seeds the first render so a crawler reads the profile. The prop is
// additive — every other test in this file renders without it.
describe('ProfilePageClient — initialProfile seed (F-24)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getProfile).mockReturnValue(new Promise(() => {}));
  });

  it('renders the profile immediately instead of the loading state', () => {
    render(
      <SessionContext.Provider value={{ account: null, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <ProfilePageClient slug="yuki-moreau" initialProfile={mockProfile} />
      </SessionContext.Provider>,
    );

    // Synchronously, on the very first render — `getProfile` is a promise that never settles here,
    // so nothing but the seed can have produced this.
    expect(screen.getByText('Yuki Moreau')).toBeInTheDocument();
  });
});

describe('ProfilePageClient — loaded', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getProfile).mockResolvedValue(mockProfile);
    vi.mocked(updateMyProfile).mockResolvedValue(mockProfile);
  });

  it('renders displayName', async () => {
    renderProfile('yuki-moreau');
    expect(await screen.findByText('Yuki Moreau')).toBeInTheDocument();
  });

  it('renders roleLine when present', async () => {
    renderProfile('yuki-moreau');
    await screen.findByText('Yuki Moreau');
    expect(screen.getByText('encre & screentone')).toBeInTheDocument();
  });

  it('renders seeking banner when seeking.active is true', async () => {
    renderProfile('yuki-moreau');
    await screen.findByText('Yuki Moreau');
    expect(
      screen.getByText(/cherche actuellement une personne au scénario/i)
    ).toBeInTheDocument();
  });

  it('does not render seeking banner when seeking.active is false', async () => {
    vi.mocked(getProfile).mockResolvedValue({
      ...mockProfile,
      seeking: { ...mockProfile.seeking, active: false, text: null },
    });
    renderProfile('yuki-moreau');
    await screen.findByText('Yuki Moreau');
    expect(screen.queryByText(/cherche actuellement/i)).not.toBeInTheDocument();
  });

  it('renders stats row (abonnés, J\'aime, œuvres, soutiens)', async () => {
    renderProfile('yuki-moreau');
    await screen.findByText('Yuki Moreau');
    expect(screen.getByText('abonnés')).toBeInTheDocument();
    expect(screen.getByText(/j'aime/i)).toBeInTheDocument();
    expect(screen.getByText('œuvres')).toBeInTheDocument();
    expect(screen.getByText('soutiens')).toBeInTheDocument();
  });

  it('renders the "Genres & affinités" section label', async () => {
    renderProfile('yuki-moreau');
    await screen.findByText('Yuki Moreau');
    expect(screen.getByText(/genres & affinités/i)).toBeInTheDocument();
  });

  it('renders the tablist', async () => {
    renderProfile('yuki-moreau');
    await screen.findByText('Yuki Moreau');
    expect(screen.getByRole('tablist')).toBeInTheDocument();
  });
});

describe('ProfilePageClient — visitor view', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getProfile).mockResolvedValue(mockProfile);
  });

  it('shows action buttons for visitor (no session)', async () => {
    renderProfile('yuki-moreau', null);
    await screen.findByText('Yuki Moreau');
    expect(screen.getByRole('button', { name: /suivre/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^message$/i })).toBeInTheDocument();
  });

  it('does not show "Modifier le profil" for visitor', async () => {
    renderProfile('yuki-moreau', null);
    await screen.findByText('Yuki Moreau');
    expect(screen.queryByRole('button', { name: /modifier le profil/i })).not.toBeInTheDocument();
  });
});

describe('ProfilePageClient — owner view', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getProfile).mockResolvedValue(mockProfile);
  });

  it('shows "Modifier le profil" button for owner', async () => {
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    expect(screen.getByRole('button', { name: /modifier le profil/i })).toBeInTheDocument();
  });

  it('does not show visitor action buttons for owner', async () => {
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    // "＋ Se connecter" is only for visitors
    expect(screen.queryByRole('button', { name: /se connecter/i })).not.toBeInTheDocument();
  });

  it('clicking "Modifier le profil" shows edit form with "Enregistrer" and "Annuler"', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    expect(screen.getByRole('button', { name: /enregistrer/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /annuler/i })).toBeInTheDocument();
  });

  it('"Annuler" exits edit mode', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    await user.click(screen.getByRole('button', { name: /annuler/i }));
    expect(screen.queryByRole('button', { name: /enregistrer/i })).not.toBeInTheDocument();
  });

  it('shows UploadControl for avatar when edit mode is active (F-10)', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    // The UploadControl drop zone should appear with its label (P10: « Avatar »)
    expect(screen.getByText('Avatar')).toBeInTheDocument();
    expect(screen.getByText(/Glissez une image/i)).toBeInTheDocument();
  });

  it('passes the current avatar to UploadControl as the side-preview source (FE-15/V13)', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    // The avatar module hands its current avatar to the always-droppable box as the side preview.
    expect(capturedCurrentUrl).toBe(mockProfile.avatar);
  });

  it('"Enregistrer" calls updateMyProfile and exits edit mode', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    await user.click(screen.getByRole('button', { name: /enregistrer/i }));
    await waitFor(() => expect(vi.mocked(updateMyProfile)).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /enregistrer/i })).not.toBeInTheDocument()
    );
  });
});

describe('ProfilePageClient — seeking "Genres" chip picker (F-20)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getProfile).mockResolvedValue(mockProfile);
    vi.mocked(updateMyProfile).mockResolvedValue(mockProfile);
  });

  async function openEdit(user: ReturnType<typeof userEvent.setup>) {
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
  }

  // Scoped to the seeking "Genres" panel only — the tag cloud ("Genres &
  // affinités") uses the same mock tags ('Seinen', 'Thriller') and (round 1b)
  // now renders identical "Retirer <tag>" chips, so an unscoped query would
  // match both sections.
  function seekingGenresPanel() {
    return screen.getByText('Genres', { exact: true }).closest('div') as HTMLElement;
  }

  it('label reads "Genres" without "séparés par virgule"', async () => {
    const user = userEvent.setup();
    await openEdit(user);
    expect(screen.getByText('Genres')).toBeInTheDocument();
    expect(screen.queryByText(/séparés par virgule/i)).not.toBeInTheDocument();
  });

  it('renders existing seeking genres as removable chips', async () => {
    const user = userEvent.setup();
    await openEdit(user);
    const panel = within(seekingGenresPanel());
    expect(panel.getByRole('button', { name: /retirer seinen/i })).toBeInTheDocument();
    expect(panel.getByRole('button', { name: /retirer thriller/i })).toBeInTheDocument();
  });

  it('adding a vocabulary genre via the suggestion input renders a new removable chip', async () => {
    const user = userEvent.setup();
    await openEdit(user);
    const input = screen.getByRole('combobox', { name: /ajouter un genre/i });
    await user.type(input, 'Dark Fantasy');
    await user.keyboard('{Enter}');
    expect(
      await within(seekingGenresPanel()).findByRole('button', { name: /retirer dark fantasy/i })
    ).toBeInTheDocument();
  });

  it('clicking "Retirer" removes the chip', async () => {
    const user = userEvent.setup();
    await openEdit(user);
    const panel = within(seekingGenresPanel());
    await user.click(panel.getByRole('button', { name: /retirer seinen/i }));
    expect(panel.queryByRole('button', { name: /retirer seinen/i })).not.toBeInTheDocument();
    expect(panel.getByRole('button', { name: /retirer thriller/i })).toBeInTheDocument();
  });

  it('adding a genre that already exists (case-insensitive) is a no-op', async () => {
    const user = userEvent.setup();
    await openEdit(user);
    const input = screen.getByRole('combobox', { name: /ajouter un genre/i });
    await user.type(input, 'seinen');
    await user.keyboard('{Enter}');
    expect(
      within(seekingGenresPanel()).getAllByRole('button', { name: /retirer seinen/i })
    ).toHaveLength(1);
  });

  it('persists the updated seeking.genres on save', async () => {
    const user = userEvent.setup();
    await openEdit(user);
    const input = screen.getByRole('combobox', { name: /ajouter un genre/i });
    await user.type(input, 'Dark Fantasy');
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: /enregistrer/i }));
    await waitFor(() =>
      expect(vi.mocked(updateMyProfile)).toHaveBeenCalledWith(
        expect.objectContaining({
          seeking: expect.objectContaining({
            genres: expect.arrayContaining(['Seinen', 'Thriller', 'Dark Fantasy']),
          }),
        })
      )
    );
  });
});

describe('ProfilePageClient — edit form ergonomics pass (on-brand controls + sections)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getProfile).mockResolvedValue(mockProfile);
    vi.mocked(updateMyProfile).mockResolvedValue(mockProfile);
  });

  async function openEdit(user: ReturnType<typeof userEvent.setup>) {
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
  }

  it('groups the form into titled sections: a "Photo de profil" group, "Informations", and "Recherche de partenaire"', async () => {
    const user = userEvent.setup();
    await openEdit(user);
    expect(screen.getByRole('group', { name: 'Photo de profil' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Informations' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Recherche de partenaire' })).toBeInTheDocument();
  });

  it('« Je cherche » is a single-choice pill group (native radios) holding the saved target role', async () => {
    const user = userEvent.setup();
    await openEdit(user);
    const group = within(screen.getByRole('group', { name: 'Je cherche' }));
    expect(group.getByRole('radio', { name: 'Scénario' })).toBeChecked();
    await user.click(group.getByRole('radio', { name: 'Dessin' }));
    await user.click(screen.getByRole('button', { name: /enregistrer/i }));
    await waitFor(() => expect(updateMyProfile).toHaveBeenCalled());
    expect(vi.mocked(updateMyProfile).mock.calls[0][0].seeking?.targetRole).toBe('dessinateur·rice');
  });

  it('« Disponibilité » edits the MC-1 availability and saves it', async () => {
    const user = userEvent.setup();
    await openEdit(user);
    const group = within(screen.getByRole('group', { name: 'Disponibilité' }));
    expect(group.getByRole('radio', { name: PARTNER_AVAILABILITIES[1].fr })).toBeChecked();
    await user.click(group.getByRole('radio', { name: 'Indisponible' }));
    await user.click(screen.getByRole('button', { name: /enregistrer/i }));
    await waitFor(() => expect(updateMyProfile).toHaveBeenCalled());
    expect(vi.mocked(updateMyProfile).mock.calls[0][0].availability).toBe('indisponible');
  });

  it('replaces the profile with the full-width form (no profile shell while editing)', async () => {
    const user = userEvent.setup();
    await openEdit(user);
    expect(screen.getByRole('heading', { level: 1, name: 'Modifier mon profil' })).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('the "Recherche active" control is a real checkbox with an accessible name, keyboard-toggleable', async () => {
    const user = userEvent.setup();
    await openEdit(user);
    const checkbox = screen.getByRole('checkbox', { name: /je cherche des partenaires/i });
    expect(checkbox).toBeChecked(); // mock profile has seeking.active: true
    checkbox.focus();
    await user.keyboard(' ');
    expect(checkbox).not.toBeChecked();
    // Sub-fields (target role, genres, project length) hide once inactive.
    expect(screen.queryByRole('group', { name: 'Je cherche' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Longueur de projet')).not.toBeInTheDocument();
  });

  it('anchors Enregistrer/Annuler at the end of the form, after the last section', async () => {
    const user = userEvent.setup();
    await openEdit(user);
    const projectLengthInput = screen.getByLabelText('Longueur de projet');
    const saveBtn = screen.getByRole('button', { name: /enregistrer/i });
    // eslint-disable-next-line no-bitwise
    expect(
      projectLengthInput.compareDocumentPosition(saveBtn) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});

describe('ProfilePageClient — blocked-by-target disclosure (MC-10 round 2, F9)', () => {
  it('renders "Profil indisponible" + the disclosure copy and hides the profile shell', async () => {
    vi.mocked(getProfile).mockResolvedValue({ ...mockProfile, blockedByTarget: true });
    renderProfile('yuki-moreau', { ...mockAccount, slug: 'camille-r' } as AccountSummary);
    expect(await screen.findByText('Profil indisponible')).toBeInTheDocument();
    expect(screen.getByText('Cette personne vous bloque.')).toBeInTheDocument();
    // No profile shell: no tabs, no action buttons, no stats.
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /suivre/i })).not.toBeInTheDocument();
    expect(screen.queryByText('abonnés')).not.toBeInTheDocument();
  });
});

describe('ProfilePageClient — "Bloqué" pill placement (MC-10 round 2, F9)', () => {
  it('renders the "Bloqué" pill in the name block (not the action row) when the viewer has blocked this profile', async () => {
    vi.mocked(getProfile).mockResolvedValue({ ...mockProfile, viewerHasBlocked: true });
    renderProfile('yuki-moreau', { ...mockAccount, slug: 'camille-r' } as AccountSummary);
    // The pill lives next to the <h1> name, not inside the visitor action-button row.
    const pill = await screen.findByText('Bloqué');
    expect(pill).toBeInTheDocument();
    expect(pill.closest('[role="dialog"]')).toBeNull();
    // Actions are still present (the pill was moved out of, not instead of, the action row).
    expect(screen.getByRole('button', { name: /proposer une collab/i })).toBeInTheDocument();
  });

  it('does not render the pill when the viewer has not blocked this profile', async () => {
    vi.mocked(getProfile).mockResolvedValue({ ...mockProfile, viewerHasBlocked: false });
    renderProfile('yuki-moreau', { ...mockAccount, slug: 'camille-r' } as AccountSummary);
    expect(await screen.findByRole('button', { name: /proposer une collab/i })).toBeInTheDocument();
    expect(screen.queryByText('Bloqué')).not.toBeInTheDocument();
  });
});

describe('ProfilePageClient — error state', () => {
  it('shows error message when profile fetch fails with 404', async () => {
    vi.mocked(getProfile).mockRejectedValue({
      statusCode: 404,
      message: 'Profil introuvable',
      error: 'NOT_FOUND',
    });
    renderProfile('inconnu');
    expect(await screen.findByText(/profil introuvable/i)).toBeInTheDocument();
  });
});

describe('ProfilePageClient — avatar delete (F-10 enhancement)', () => {
  const mockRefresh = vi.fn().mockResolvedValue(undefined);

  function renderOwnerWithAvatar() {
    const profileWithAvatar: ProfileResponse = {
      ...mockProfile,
      avatar: 'https://cdn/avatar/web.webp',
    };
    vi.mocked(getProfile).mockResolvedValue(profileWithAvatar);
    return render(
      <SessionContext.Provider
        value={{ account: mockAccount, loading: false, refresh: mockRefresh, logout: vi.fn() }}
      >
        <ProfilePageClient slug="yuki-moreau" />
      </SessionContext.Provider>,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(deleteAvatar).mockResolvedValue({
      ...mockAccount,
      avatar: null,
    });
    // jsdom stubs for URL blob APIs (used by UploadControl crop flow inside edit panel)
    URL.createObjectURL = vi.fn(() => 'blob:mock-url') as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
  });

  it('does not show "Retirer" when avatar is null', async () => {
    vi.mocked(getProfile).mockResolvedValue({ ...mockProfile, avatar: null });
    renderProfile('yuki-moreau', mockAccount);
    const user = userEvent.setup();
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    expect(screen.queryByRole('button', { name: /retirer l'avatar/i })).not.toBeInTheDocument();
  });

  it('shows "Retirer" button in edit mode when owner has avatar', async () => {
    renderOwnerWithAvatar();
    const user = userEvent.setup();
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    expect(screen.getByRole('button', { name: /retirer l'avatar/i })).toBeInTheDocument();
  });

  it('clicking "Retirer" shows confirm dialog', async () => {
    renderOwnerWithAvatar();
    const user = userEvent.setup();
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    await user.click(screen.getByRole('button', { name: /retirer l'avatar/i }));
    expect(screen.getByText(/retirer l'avatar \?/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /oui, retirer/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Non$/i })).toBeInTheDocument();
  });

  it('"Non" cancels and restores delete button', async () => {
    renderOwnerWithAvatar();
    const user = userEvent.setup();
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    await user.click(screen.getByRole('button', { name: /retirer l'avatar/i }));
    await user.click(screen.getByRole('button', { name: /^Non$/i }));
    expect(screen.getByRole('button', { name: /retirer l'avatar/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /oui, retirer/i })).not.toBeInTheDocument();
    expect(deleteAvatar).not.toHaveBeenCalled();
  });

  it('"Oui, retirer" calls deleteAvatar, clears avatar, and refreshes session', async () => {
    renderOwnerWithAvatar();
    const user = userEvent.setup();
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    await user.click(screen.getByRole('button', { name: /retirer l'avatar/i }));
    await user.click(screen.getByRole('button', { name: /oui, retirer/i }));

    await waitFor(() => expect(deleteAvatar).toHaveBeenCalledOnce());
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());

    // After deletion, "Retirer" button should disappear (avatar is null now)
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /retirer l'avatar/i })).not.toBeInTheDocument(),
    );
  });

  it('avatar img has object-fit cover style', async () => {
    renderOwnerWithAvatar();
    await screen.findByText('Yuki Moreau');
    // Avatar now has role="button" for lightbox trigger; query by alt text instead
    const img = screen.getByAltText('Yuki Moreau');
    expect(img).toHaveStyle({ objectFit: 'cover' });
  });
});

describe('ProfilePageClient — save button disabled while upload is busy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getProfile).mockResolvedValue(mockProfile);
    vi.mocked(updateMyProfile).mockResolvedValue(mockProfile);
  });

  it('Enregistrer is enabled initially in edit mode', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    const btn = screen.getByRole('button', { name: /enregistrer/i });
    expect(btn).not.toBeDisabled();
  });

  it('Enregistrer is disabled and shows hint when upload is busy', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));

    // Simulate UploadControl reporting busy
    expect(capturedOnBusyChange).toBeDefined();
    capturedOnBusyChange!(true);

    await waitFor(() => {
      const btn = screen.getByRole('button', { name: /optimisation en cours/i });
      expect(btn).toBeDisabled();
    });
  });

  it('Enregistrer is re-enabled when upload finishes', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));

    capturedOnBusyChange!(true);
    await waitFor(() => expect(screen.getByRole('button', { name: /optimisation en cours/i })).toBeDisabled());

    capturedOnBusyChange!(false);
    await waitFor(() => expect(screen.getByRole('button', { name: /enregistrer/i })).not.toBeDisabled());
  });
});

describe('ProfilePageClient — avatar fullscreen lightbox', () => {
  const profileWithAvatar: ProfileResponse = {
    ...mockProfile,
    avatar: 'https://cdn/avatar/web.webp',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getProfile).mockResolvedValue(profileWithAvatar);
  });

  it('clicking the avatar img opens the fullscreen lightbox dialog', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', null);
    await screen.findByText('Yuki Moreau');

    // Avatar now has role="button" for lightbox; query by its aria-label
    const avatarBtn = screen.getByRole('button', { name: /voir la photo de profil/i });
    await user.click(avatarBtn);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('✕ button closes the lightbox', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', null);
    await screen.findByText('Yuki Moreau');

    await user.click(screen.getByRole('button', { name: /voir la photo de profil/i }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /fermer/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('clicking the backdrop closes the lightbox', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', null);
    await screen.findByText('Yuki Moreau');

    await user.click(screen.getByRole('button', { name: /voir la photo de profil/i }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());

    // Click directly on the dialog backdrop (the dialog element itself)
    await user.click(screen.getByRole('dialog'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('Escape key closes the lightbox', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', null);
    await screen.findByText('Yuki Moreau');

    await user.click(screen.getByRole('button', { name: /voir la photo de profil/i }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('halftone fallback (no avatar) renders no clickable lightbox trigger', async () => {
    vi.mocked(getProfile).mockResolvedValue({ ...mockProfile, avatar: null });
    renderProfile('yuki-moreau', null);
    await screen.findByText('Yuki Moreau');

    // No img with button role (halftone is aria-hidden)
    expect(screen.queryByRole('img', { name: /yuki moreau/i })).not.toBeInTheDocument();
    // No lightbox trigger button
    expect(screen.queryByRole('button', { name: /voir la photo/i })).not.toBeInTheDocument();
  });
});

describe('ProfilePageClient — MC-1 country + région location (round 2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getProfile).mockResolvedValue(mockProfile);
    vi.mocked(updateMyProfile).mockResolvedValue(mockProfile);
  });

  it('shows the composed location ("Région, Pays") in read mode', async () => {
    renderProfile('yuki-moreau', null);
    expect(await screen.findByText('Bretagne, France')).toBeInTheDocument();
  });

  it('offers "Pays" with French country names and no "Ville" input in edit mode', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    await user.click(screen.getByLabelText('Pays')); // open the combobox listbox
    expect(screen.getByRole('option', { name: 'Japon' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Ville')).not.toBeInTheDocument();
  });

  it('shows the "Région" select only when the country is France', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    // fixture country = FR → Région visible
    expect(screen.getByLabelText('Région')).toBeInTheDocument();
    await pickCountry(user, 'Japon');
    expect(screen.queryByLabelText('Région')).not.toBeInTheDocument();
  });

  it('lets the owner filter the "Pays" list by typing, then pick a narrowed option', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    await user.click(screen.getByLabelText('Pays'));
    const search = screen.getByRole('textbox', { name: 'Rechercher un pays' });
    await user.type(search, 'jap');
    // list narrows to the match; unrelated countries drop out
    expect(screen.getByRole('option', { name: 'Japon' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'France' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Japon' }));
    // picking updates the value: Région (FR-only) disappears and save sends JP
    expect(screen.queryByLabelText('Région')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /enregistrer/i }));
    await waitFor(() => expect(updateMyProfile).toHaveBeenCalled());
    expect(vi.mocked(updateMyProfile).mock.calls[0][0]).toMatchObject({ country: 'JP' });
  });

  it('PATCHes {country, region} with region nulled when leaving France, and never sends city', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    await pickCountry(user, 'Japon');
    await user.click(screen.getByRole('button', { name: /enregistrer/i }));
    await waitFor(() => expect(updateMyProfile).toHaveBeenCalled());
    const body = vi.mocked(updateMyProfile).mock.calls[0][0];
    expect(body).toMatchObject({ country: 'JP', region: null });
    expect(body).not.toHaveProperty('city');
  });
});

describe('ProfilePageClient — MC-1 §9 creator type(s)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getProfile).mockResolvedValue(mockProfile);
    vi.mocked(updateMyProfile).mockResolvedValue(mockProfile);
  });

  it('shows the creator role(s) in read mode', async () => {
    renderProfile('yuki-moreau', null);
    expect(await screen.findByText('Dessin')).toBeInTheDocument();
  });

  it('lets the owner add a second creator type via toggle buttons and PATCHes both', async () => {
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    const scenariste = screen.getByRole('button', { name: 'Scénario' });
    expect(scenariste).toHaveAttribute('aria-pressed', 'false');
    await user.click(scenariste);
    expect(scenariste).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: /enregistrer/i }));
    await waitFor(() => expect(updateMyProfile).toHaveBeenCalled());
    const body = vi.mocked(updateMyProfile).mock.calls[0][0];
    expect(body.creatorRoles).toEqual(['dessinateur', 'scenariste']);
  });

  // Regression: a creator-role change must persist regardless of a hidden, inactive seeking that
  // still holds a stale/legacy targetRole (e.g. seeded 'dessinateur' vs the current
  // SEEKING_TARGET_ROLES 'dessinateur·rice'). handleSave used to resubmit the whole editData, so the
  // invalid targetRole 400'd the entire PATCH — creatorRoles never persisted and the error was
  // swallowed. The save must NOT resubmit an inactive/invalid targetRole.
  it('persists a creator-role change even when an inactive seeking holds a stale/legacy targetRole', async () => {
    vi.mocked(getProfile).mockResolvedValue({
      ...mockProfile,
      seeking: {
        active: false,
        targetRole: 'dessinateur' as ProfileResponse['seeking']['targetRole'], // legacy/invalid vocab
        genres: [],
        projectLength: 'projet long',
        text: null,
      },
    });
    const user = userEvent.setup();
    renderProfile('yuki-moreau', mockAccount);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('button', { name: /modifier le profil/i }));
    await user.click(screen.getByRole('button', { name: 'Scénario' }));
    await user.click(screen.getByRole('button', { name: /enregistrer/i }));
    await waitFor(() => expect(updateMyProfile).toHaveBeenCalled());
    const body = vi.mocked(updateMyProfile).mock.calls[0][0];
    expect(body.creatorRoles).toEqual(['dessinateur', 'scenariste']);
    // the hidden, stale targetRole must be dropped, not resubmitted (it would reject the PATCH)
    expect(body.seeking?.targetRole).toBeNull();
  });
});

// F-1 — le « @ » (slug de profil) est choisi à l'inscription et sert d'URL publique. Il n'était
// affiché nulle part, donc jamais apprenable ; il est désormais montré sous le nom (2026-08-02).
describe('ProfilePageClient — le « @ » sous le nom', () => {
  it('affiche le slug du profil sous le nom d’affichage', async () => {
    renderProfile('yuki-moreau');
    await screen.findByRole('heading', { level: 1 });
    const handle = document.querySelector('[data-profile-handle]');
    expect(handle).not.toBeNull();
    expect(handle!.textContent).toContain('@');
    expect(handle!.textContent).toContain('yuki-moreau');
  });
});
