// Thin fetch wrapper — all requests use credentials:'include' for the ep_session cookie (D3).
import { NEWS_CATEGORY_QUERY, VIEW_AS_READ_ONLY } from '@encre-et-plume/shared';
import type {
  CreateProjectExportRequest,
  ImportProjectRequest,
  ProjectJobItem,
  NewsArticle,
  NewsCategory,
  NewsFeedResponse,
  SignupRequest,
  SignupResponse,
  LoginRequest,
  AuthResponse,
  AccountSummary,
  ApiError,
  ProfileResponse,
  PortfolioItemResponse,
  UpdateProfileRequest,
  UpdatePreferencesRequest,
  NotificationItem,
  UnreadCounts,
  MarkAllReadResponse,
  SearchResponse,
  SearchResultType,
  VerifyEmailConfirmRequest,
  VerifyEmailConfirmResponse,
  RequestVerificationEmailRequest,
  RequestVerificationEmailResponse,
  RequestPasswordResetRequest,
  RequestPasswordResetResponse,
  ConfirmPasswordResetRequest,
  ConfirmPasswordResetResponse,
  LegalDocumentDto,
  LegalKind,
  ConsentDto,
  ConsentResponse,
  // F-18 security types
  TwoFactorRequiredResponse,
  ChangeEmailRequest,
  ChangeEmailResponse,
  ConfirmEmailChangeResponse,
  ChangePasswordRequest,
  ChangePasswordResponse,
  SecurityOverviewResponse,
  SessionListResponse,
  TwoFactorSetupResponse,
  TwoFactorConfirmRequest,
  TwoFactorConfirmResponse,
  TwoFactorDisableRequest,
  TwoFactorDisableResponse,
  TwoFactorVerifyRequest,
  FollowersResponse,
  ContestDetail,
  ContestEntriesResponse,
  ContestEntryCreated,
  ContestEntryFeedback,
  ContestListResponse,
  ContestStatus,
  ContestSubmissionOptions,
  EnterContestRequest,
  ShareMeta,
  ShareTargetType,
  StartViewAsRequest,
} from '@encre-et-plume/shared';

import { API_ORIGIN } from './api-origin';
import { showNotice } from './toastBus';

const BASE = API_ORIGIN;

// F-9/F-21: the last API response's correlation id, read from the x-request-id header
// (needs CORS `exposedHeaders: ['x-request-id']`). Enriches the bug-report context.
let lastRequestId: string | null = null;

/** Task 25: asks SessionProvider to read /auth/me again (the « Voir en tant que » mode may have started or ended). */
export const SESSION_CHECK_EVENT = 'ep:session-check';
export const getLastRequestId = (): string | null => lastRequestId;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  lastRequestId = res.headers.get('x-request-id') ?? lastRequestId;
  if (!res.ok) {
    // Surface the French message from ApiError when available
    const err: ApiError = await res
      .json()
      .catch(() => ({ statusCode: res.status, message: 'Erreur réseau', error: 'NETWORK_ERROR' }));
    // Task 25: a write control the « Voir en tant que » lock missed still fails safely, and says why; the session is
    // read again (a mode started in another tab turns the banner on).
    if (err.error === VIEW_AS_READ_ONLY) {
      showNotice(err.message);
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_CHECK_EVENT));
    }
    throw err;
  }
  // 204 No Content (logout) has no body
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const signup = (body: SignupRequest): Promise<SignupResponse> =>
  request<SignupResponse>('/auth/signup', { method: 'POST', body: JSON.stringify(body) });

export const login = (body: LoginRequest): Promise<AuthResponse | TwoFactorRequiredResponse> =>
  request<AuthResponse | TwoFactorRequiredResponse>('/auth/login', { method: 'POST', body: JSON.stringify(body) });

export const logout = (): Promise<void> =>
  request<void>('/auth/logout', { method: 'POST' });

export const getMe = (): Promise<AccountSummary> =>
  request<AccountSummary>('/auth/me');

/** Task 25 « Voir en tant que » (admin only): start viewing the site as an account, read-only; stop. */
export const startViewAs = (accountId: string): Promise<void> =>
  request<void>('/admin/view-as', { method: 'POST', body: JSON.stringify({ accountId } satisfies StartViewAsRequest) });

export const stopViewAs = (): Promise<void> =>
  request<void>('/admin/view-as/stop', { method: 'POST' });

// ─── Age verification & 18+ gating (DR-10) ───────────────────────────────────
import type { UpdateBirthdateRequest } from '@encre-et-plume/shared';
import type { RightsLocationResponse, RightsResponse, RightsVersionsResponse, TalentWorksResponse, UpdateRightsRequest } from '@encre-et-plume/shared';

export const updateMyBirthdate = (birthdate: string): Promise<AccountSummary> =>
  request<AccountSummary>('/accounts/me/birthdate', {
    method: 'PATCH',
    body: JSON.stringify({ birthdate } satisfies UpdateBirthdateRequest),
  });

import type { BirthdateResponse } from '@encre-et-plume/shared';

export const getMyBirthdate = (): Promise<BirthdateResponse> =>
  request<BirthdateResponse>('/accounts/me/birthdate');

export const getProfile = (slug: string): Promise<ProfileResponse> =>
  request<ProfileResponse>(`/profiles/${slug}`);

export const getProfilePortfolio = (slug: string): Promise<PortfolioItemResponse[]> =>
  request<PortfolioItemResponse[]>(`/profiles/${slug}/portfolio`);

// F-3 / PUB-3: the profile « Avis » tab (the person's published reviews, newest first).
export const getProfileReviews = (slug: string, cursor?: string): Promise<import('@encre-et-plume/shared').ProfileReviewsResponse> =>
  request(`/profiles/${encodeURIComponent(slug)}/reviews${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);

export const updateMyProfile = (body: UpdateProfileRequest): Promise<ProfileResponse> =>
  request<ProfileResponse>('/profiles/me', { method: 'PATCH', body: JSON.stringify(body) });

// ─── Preferences (F-6) ───────────────────────────────────────────────────────

export const updateMyPreferences = (body: UpdatePreferencesRequest): Promise<AccountSummary> =>
  request<AccountSummary>('/accounts/me/preferences', { method: 'PATCH', body: JSON.stringify(body) });

// ─── Notifications (F-5) ─────────────────────────────────────────────────────

export const getNotifications = (): Promise<NotificationItem[]> =>
  request<NotificationItem[]>('/notifications');

export const getUnreadCounts = (): Promise<UnreadCounts> =>
  request<UnreadCounts>('/notifications/unread-counts');

export const markNotificationRead = (id: string): Promise<void> =>
  request<void>(`/notifications/${id}/read`, { method: 'POST' });

export const markAllNotificationsRead = (): Promise<MarkAllReadResponse> =>
  request<MarkAllReadResponse>('/notifications/read-all', { method: 'POST' });

// ─── Search (F-7) ────────────────────────────────────────────────────────────

export const search = (q: string, scope?: SearchResultType): Promise<SearchResponse> =>
  request<SearchResponse>(
    `/search?q=${encodeURIComponent(q)}${scope ? `&scope=${scope}` : ''}`,
  );

// ─── Onboarding (F-17) ───────────────────────────────────────────────────────

import type { OnboardingRequest } from '@encre-et-plume/shared';

export const completeOnboarding = (body: OnboardingRequest): Promise<AccountSummary> =>
  request<AccountSummary>('/me/onboarding', { method: 'POST', body: JSON.stringify(body) });

// ─── Email verification (F-11) ───────────────────────────────────────────────

export const resendVerificationEmail = (email: string): Promise<RequestVerificationEmailResponse> =>
  request<RequestVerificationEmailResponse>('/auth/verify-email/request', {
    method: 'POST',
    body: JSON.stringify({ email } satisfies RequestVerificationEmailRequest),
  });

export const confirmEmail = (token: string): Promise<VerifyEmailConfirmResponse> =>
  request<VerifyEmailConfirmResponse>('/auth/verify-email/confirm', {
    method: 'POST',
    body: JSON.stringify({ token } satisfies VerifyEmailConfirmRequest),
  });

// ─── Password reset (F-12) ───────────────────────────────────────────────────

export const requestPasswordReset = (body: RequestPasswordResetRequest): Promise<RequestPasswordResetResponse> =>
  request<RequestPasswordResetResponse>('/auth/password-reset/request', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const confirmPasswordReset = (body: ConfirmPasswordResetRequest): Promise<ConfirmPasswordResetResponse> =>
  request<ConfirmPasswordResetResponse>('/auth/password-reset/confirm', {
    method: 'POST',
    body: JSON.stringify(body),
  });

// ─── Queue health (F-8, admin only) ──────────────────────────────────────────
import type { QueueHealthResponse } from '@encre-et-plume/shared';

export const getQueueHealth = (): Promise<QueueHealthResponse> =>
  request<QueueHealthResponse>('/admin/queues/health');

// ─── Platform stats (AD-7, admin only) ───────────────────────────────────────
import type { AdminStats, TrendExportList } from '@encre-et-plume/shared';

/** Task 36: the statistics query: a period preset (`window`) or `from`/`to`, the « Genre » ids and « Format » filters, and
 *  the ranked lists' rows. GET /editeur/trends takes all of it, GET /admin/stats and the exports all but `limit`. */
export interface TrendsParams {
  window?: number;
  from?: string;
  to?: string;
  genre?: string[];
  format?: string;
  limit?: number;
}
export function trendsQuery(p: TrendsParams): string {
  const qs = new URLSearchParams();
  if (p.from && p.to) {
    qs.set('from', p.from);
    qs.set('to', p.to);
  } else if (p.window) qs.set('window', String(p.window));
  if (p.genre?.length) qs.set('genre', p.genre.join(','));
  if (p.format) qs.set('format', p.format);
  if (p.limit) qs.set('limit', String(p.limit));
  return qs.toString();
}

export const getAdminStats = (p: TrendsParams = {}): Promise<AdminStats> => {
  const qs = trendsQuery({ ...p, limit: undefined });
  return request<AdminStats>(`/admin/stats${qs ? `?${qs}` : ''}`);
};
/** Task 36 fix 2: the admin page's Tendances part, the same response in the `admin` scope (every public work, 18+ and
 *  withdrawn ones included), which the server picks from the caller's role, never from the query. */
export const getAdminTrends = (p: TrendsParams): Promise<TrendsResponse> => request<TrendsResponse>(`/admin/stats/trends?${trendsQuery(p)}`);
/** Task 36: the CSV of one Tendances list over the page's period and filters (admin only; a plain download link). */
export const trendsExportUrl = (list: TrendExportList, p: TrendsParams): string =>
  `${API_ORIGIN}/admin/stats/trends/export?list=${list}&${trendsQuery({ ...p, limit: undefined })}`;

// ─── Admin users (AD-1) ───────────────────────────────────────────────────────
import type { AccountSummary as AdminAccountSummary, BanRequest, UnbanRequest, UserRole as AdminUserRole } from '@encre-et-plume/shared';

export const changeUserRole = (userId: string, role: AdminUserRole): Promise<AdminAccountSummary> =>
  request<AdminAccountSummary>(`/admin/users/${encodeURIComponent(userId)}/role`, { method: 'PATCH', body: JSON.stringify({ role }) });

// AD-6: ban / unban (204, admin only; the API answers 409 for the last admin or a repeat).
export const banUser = (userId: string, body: BanRequest): Promise<void> =>
  request<void>(`/admin/users/${encodeURIComponent(userId)}/ban`, { method: 'POST', body: JSON.stringify(body) });

export const unbanUser = (userId: string, body: UnbanRequest = {}): Promise<void> =>
  request<void>(`/admin/users/${encodeURIComponent(userId)}/unban`, { method: 'POST', body: JSON.stringify(body) });

// AD-6: bulk role and sanction actions (at most ADMIN_BULK_MAX ids, one shared reason; admins and self are skipped and reported).
import type { BulkUsersRequest } from '@encre-et-plume/shared';

export const bulkUsers = (body: BulkUsersRequest): Promise<AdminBulkResult> =>
  request<AdminBulkResult>('/admin/users/bulk', { method: 'POST', body: JSON.stringify(body) });

/** 204; 409 « Cette adresse est déjà vérifiée. » */
export const resendUserVerificationEmail = (userId: string): Promise<void> =>
  request<void>(`/admin/users/${encodeURIComponent(userId)}/verification-email`, { method: 'POST' });

// ─── Sanctions and appeals (AD-13) ───────────────────────────────────────────
import type {
  AdminSanctionsResponse,
  AppealByTokenResponse,
  AppealDto,
  DecideAppealRequest,
  IssueSanctionRequest,
  MySanctionsResponse,
} from '@encre-et-plume/shared';

/** Staff: a warning or a suspension (a ban keeps its own admin endpoint above). */
export const sanctionUser = (userId: string, body: IssueSanctionRequest): Promise<void> =>
  request<void>(`/admin/users/${encodeURIComponent(userId)}/sanctions`, { method: 'POST', body: JSON.stringify(body) });

export const getUserSanctions = (userId: string, cursor?: string): Promise<AdminSanctionsResponse> =>
  request<AdminSanctionsResponse>(`/admin/users/${encodeURIComponent(userId)}/sanctions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);

export const liftSanction = (id: string, reason: string): Promise<void> =>
  request<void>(`/admin/sanctions/${encodeURIComponent(id)}/lift`, { method: 'POST', body: JSON.stringify({ reason }) });

export const decideAppeal = (id: string, body: DecideAppealRequest): Promise<void> =>
  request<void>(`/admin/appeals/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });

export const getMySanctions = (cursor?: string): Promise<MySanctionsResponse> =>
  request<MySanctionsResponse>(`/me/sanctions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);

export const acknowledgeSanction = (id: string): Promise<void> =>
  request<void>(`/me/sanctions/${encodeURIComponent(id)}/acknowledge`, { method: 'POST' });

export const appealMySanction = (id: string, message: string): Promise<AppealDto> =>
  request<AppealDto>(`/me/sanctions/${encodeURIComponent(id)}/appeal`, { method: 'POST', body: JSON.stringify({ message }) });

/** The signed e-mail link: no session (a banned person has none). */
export const getSanctionByToken = (token: string): Promise<AppealByTokenResponse> =>
  request<AppealByTokenResponse>('/appeals/lookup', { method: 'POST', body: JSON.stringify({ token }) }); // POST: a credential never goes in a URL

export const appealByToken = (token: string, message: string): Promise<AppealDto> =>
  request<AppealDto>('/appeals', { method: 'POST', body: JSON.stringify({ token, message }) });

// ─── User action log (AD-10) ──────────────────────────────────────────────────
import type { ActionLogPage, ActionLogPeopleResponse, ActionLogQuery } from '@encre-et-plume/shared';

/** `?k=v&…` from the defined, non-empty fields ('' when none). */
const queryOf = (q: object) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q as Record<string, unknown>)) if (v !== undefined && v !== '') params.set(k, String(v));
  const qs = params.toString();
  return qs ? `?${qs}` : '';
};

/** The caller's own log (the actor is the session). */
export const getMyActionLog = (q: ActionLogQuery = {}): Promise<ActionLogPage> => request<ActionLogPage>(`/me/action-log${queryOf(q)}`);

export const getActionLogPeople = (search: string): Promise<ActionLogPeopleResponse> =>
  request<ActionLogPeopleResponse>(`/admin/action-log/people?search=${encodeURIComponent(search)}`);

// AD-11 « Surveillance des messages » (admin + maintainer; the API logs every read before serving it).
import type { OversightConversationsResponse, OversightPurpose, OversightThreadResponse } from '@encre-et-plume/shared';
/** The public salon (no person, no motive). A person's conversations are an AdminTable on `/admin/conversations`. */
export const getOversightSalon = (): Promise<OversightConversationsResponse> => request<OversightConversationsResponse>('/admin/conversations?type=salon');
export const getOversightThread = (id: string, page: number, purpose: OversightPurpose): Promise<OversightThreadResponse> =>
  request<OversightThreadResponse>(`/admin/conversations/${encodeURIComponent(id)}/messages${queryOf({ page, ...purpose })}`);

// ─── Media (F-10) ─────────────────────────────────────────────────────────────
import type {
  RequestUploadRequest,
  RequestUploadResponse,
  MediaResponse,
  SignedUrlResponse,
  MediaVariants,
  SetAvatarRequest,
} from '@encre-et-plume/shared';

export const requestUpload = (body: RequestUploadRequest): Promise<RequestUploadResponse> =>
  request<RequestUploadResponse>('/media/uploads', { method: 'POST', body: JSON.stringify(body) });

export const finalizeMedia = (id: string): Promise<MediaResponse> =>
  request<MediaResponse>(`/media/${id}/finalize`, { method: 'POST' });

export const getMedia = (id: string): Promise<MediaResponse> =>
  request<MediaResponse>(`/media/${id}`);

export const getMediaSignedUrl = (id: string): Promise<SignedUrlResponse> =>
  request<SignedUrlResponse>(`/media/${id}/url`);

export const setAvatar = (mediaId: string): Promise<AccountSummary> =>
  request<AccountSummary>('/accounts/me/avatar', {
    method: 'PATCH',
    body: JSON.stringify({ mediaId } satisfies SetAvatarRequest),
  });

export const deleteAvatar = (): Promise<AccountSummary> =>
  request<AccountSummary>('/accounts/me/avatar', { method: 'DELETE' });

// ─── Privacy / RGPD (F-14) ───────────────────────────────────────────────────
import type { DataExportDto, DeleteAccountRequest, DeleteAccountResponse } from '@encre-et-plume/shared';

export const requestDataExport = (): Promise<DataExportDto> =>
  request<DataExportDto>('/me/data-export', { method: 'POST' });

export const getDataExport = (): Promise<DataExportDto> =>
  request<DataExportDto>('/me/data-export');

export const deleteAccount = (password: string): Promise<DeleteAccountResponse> =>
  request<DeleteAccountResponse>('/me/account', {
    method: 'DELETE',
    body: JSON.stringify({ password } satisfies DeleteAccountRequest),
  });

// ─── Notification preferences (F-15) ─────────────────────────────────────────
import type {
  NotificationPreferencesResponse,
  UpdateNotificationPreferencesRequest,
  UpdateNotificationPreferencesResponse,
  UnsubscribeRequest,
  UnsubscribeResponse,
} from '@encre-et-plume/shared';

export const getNotificationPreferences = (): Promise<NotificationPreferencesResponse> =>
  request<NotificationPreferencesResponse>('/me/notification-preferences');

export const updateNotificationPreferences = (changes: UpdateNotificationPreferencesRequest['changes']): Promise<UpdateNotificationPreferencesResponse> =>
  request<UpdateNotificationPreferencesResponse>('/me/notification-preferences', {
    method: 'PATCH',
    body: JSON.stringify({ changes } satisfies UpdateNotificationPreferencesRequest),
  });

export const unsubscribe = (token: string): Promise<UnsubscribeResponse> =>
  request<UnsubscribeResponse>('/unsubscribe', {
    method: 'POST',
    body: JSON.stringify({ token } satisfies UnsubscribeRequest),
  });

// ─── Legal (F-13) ────────────────────────────────────────────────────────────

export const getLegalDocument = (kind: LegalKind): Promise<LegalDocumentDto> =>
  request<LegalDocumentDto>(`/legal/${kind}`);

export const recordConsent = (body: ConsentDto): Promise<ConsentResponse> =>
  request<ConsentResponse>('/consents', { method: 'POST', body: JSON.stringify(body) });

// ─── Security (F-18) ─────────────────────────────────────────────────────────

export const getSecurityOverview = (): Promise<SecurityOverviewResponse> =>
  request<SecurityOverviewResponse>('/me/security/overview');

export const changeEmail = (body: ChangeEmailRequest): Promise<ChangeEmailResponse> =>
  request<ChangeEmailResponse>('/me/email', { method: 'PATCH', body: JSON.stringify(body) });

export const confirmEmailChange = (token: string): Promise<ConfirmEmailChangeResponse> =>
  request<ConfirmEmailChangeResponse>('/auth/email-change/confirm', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });

export const changePassword = (body: ChangePasswordRequest): Promise<ChangePasswordResponse> =>
  request<ChangePasswordResponse>('/me/password', { method: 'PATCH', body: JSON.stringify(body) });

export const getSessions = (): Promise<SessionListResponse> =>
  request<SessionListResponse>('/me/sessions');

export const revokeSession = (id: string): Promise<void> =>
  request<void>(`/me/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const revokeOtherSessions = (): Promise<void> =>
  request<void>('/me/sessions', { method: 'DELETE' });

export const twoFactorSetup = (): Promise<TwoFactorSetupResponse> =>
  request<TwoFactorSetupResponse>('/me/2fa/setup', { method: 'POST' });

export const twoFactorConfirm = (body: TwoFactorConfirmRequest): Promise<TwoFactorConfirmResponse> =>
  request<TwoFactorConfirmResponse>('/me/2fa/confirm', { method: 'POST', body: JSON.stringify(body) });

export const twoFactorDisable = (body: TwoFactorDisableRequest): Promise<TwoFactorDisableResponse> =>
  request<TwoFactorDisableResponse>('/me/2fa/disable', { method: 'POST', body: JSON.stringify(body) });

export const twoFactorVerify = (body: TwoFactorVerifyRequest): Promise<AuthResponse> =>
  request<AuthResponse>('/auth/2fa/verify', { method: 'POST', body: JSON.stringify(body) });

// ─── Home showroom (DR-1) ────────────────────────────────────────────────────
import type {
  FeaturedWork,
  TrendingWork,
  TopCreatorsResponse,
  ScheduledRelease,
  RankingRow,
  Announcement,
} from '@encre-et-plume/shared';

export const getFeatured = (): Promise<FeaturedWork[]> =>
  request<FeaturedWork[]>('/home/featured');

export const getTrending = (): Promise<TrendingWork[]> =>
  request<TrendingWork[]>('/home/trending-this-week');

export const getTopCreators = (): Promise<TopCreatorsResponse> =>
  request<TopCreatorsResponse>('/home/top-creators');

export const getScheduledReleases = (): Promise<ScheduledRelease[]> =>
  request<ScheduledRelease[]>('/home/scheduled-releases');

export const getRankingAllTime = (): Promise<RankingRow[]> =>
  request<RankingRow[]>('/home/ranking/all-time');

export const getAnnouncements = (): Promise<Announcement[]> =>
  request<Announcement[]>('/home/announcements');

// ─── Ranking "Classement" (DR-7) ──────────────────────────────────────────────
export const getRanking = (genre?: string): Promise<RankingRow[]> =>
  request<RankingRow[]>(`/ranking/all-time${genre ? `?genre=${encodeURIComponent(genre)}` : ''}`);

// Category tabs (user-requested 2026-07-05 — replaces the genre-filter chips on /classement).
import type { RankingCategory, RankingEntry } from '@encre-et-plume/shared';

export const getRankingByCategory = (category: RankingCategory): Promise<RankingEntry[]> =>
  request<RankingEntry[]>(`/ranking?category=${encodeURIComponent(category)}`);

/** Build a srcset string from MediaVariants for responsive img rendering (no next/image). */
export function buildSrcSet(variants: { thumb?: MediaVariants['thumb'] | null; web?: MediaVariants['web'] | null }): string {
  const parts: string[] = [];
  if (variants.thumb) parts.push(`${variants.thumb} 320w`);
  if (variants.web) parts.push(`${variants.web} 1280w`);
  return parts.join(', ');
}

// ─── Catalog "Découvrir" (DR-2) ───────────────────────────────────────────────
import type { CatalogResponse, ActiveContest, EditorPickItem } from '@encre-et-plume/shared';

export const getCatalog = (query: URLSearchParams): Promise<CatalogResponse> =>
  request<CatalogResponse>(`/catalog${query.toString() ? `?${query.toString()}` : ''}`);

export const getCatalogTrending = (): Promise<TrendingWork[]> =>
  request<TrendingWork[]>('/catalog/trending');

export const getActiveContest = (): Promise<ActiveContest | null> =>
  request<ActiveContest | null>('/contests/active');

export const getCatalogEditorPick = (): Promise<EditorPickItem[]> =>
  request<EditorPickItem[]>('/catalog/editor-pick');

/** PE-1 / P22 « Votre vitrine »: the verified editor's own slots, and the complete new set (in order). */
export const getMyVitrine = (): Promise<import('@encre-et-plume/shared').EditorVitrineResponse> => request('/editeur/vitrine');
export const setMyVitrine = (workIds: string[]): Promise<import('@encre-et-plume/shared').EditorVitrineResponse> =>
  request('/editeur/vitrine', { method: 'PUT', body: JSON.stringify({ workIds }) });

/** Task 24 « À repérer »: the publisher's own picks (newest first, catalogue cards), the work page toggle, add, remove. */
export const getScoutedWorks = (page = 1): Promise<CatalogResponse> => request<CatalogResponse>(`/editeur/reperees${page > 1 ? `?page=${page}` : ''}`);
export const getScoutState = (workId: string): Promise<{ scouted: boolean }> => request(`/editeur/reperees/${workId}`);
export const scoutWork = (workId: string): Promise<{ scouted: true }> =>
  request('/editeur/reperees', { method: 'POST', body: JSON.stringify({ workId }) });
export const unscoutWork = (workId: string): Promise<void> => request<void>(`/editeur/reperees/${workId}`, { method: 'DELETE' });

// ─── Work page "Œuvre" (DR-3) ─────────────────────────────────────────────────
import type { WorkDetail, WorkChaptersResponse, PlancheDto } from '@encre-et-plume/shared';

export const getWork = (slug: string): Promise<WorkDetail> =>
  request<WorkDetail>(`/works/${encodeURIComponent(slug)}`);

export const getWorkChapters = (slug: string, page: number): Promise<WorkChaptersResponse> =>
  request<WorkChaptersResponse>(`/works/${encodeURIComponent(slug)}/chapters?page=${page}`);

export const getWorkPlanches = (slug: string): Promise<PlancheDto[]> =>
  request<PlancheDto[]>(`/works/${encodeURIComponent(slug)}/planches`);

// ─── Reader "Lecteur" (DR-4) ───────────────────────────────────────────────────
import type { ChapterPagesResponse, FavoriteWorkDto, ReadingProgressInput } from '@encre-et-plume/shared';

export const getChapterPages = (slug: string, chapterNumber: number): Promise<ChapterPagesResponse> =>
  request<ChapterPagesResponse>(`/works/${encodeURIComponent(slug)}/chapters/${chapterNumber}/pages`);

export const getMyFavorites = (): Promise<FavoriteWorkDto[]> => request<FavoriteWorkDto[]>('/me/favorites');

export const putReadingProgress = (body: ReadingProgressInput): Promise<void> =>
  request<void>('/me/reading-progress', { method: 'PUT', body: JSON.stringify(body) });

// DR-3 ⋯ menu: « Marquer comme lu » and « Masquer cette série » (the session account's own).
// DR-4 « Sens de lecture », per reader and per work (a visitor keeps it in localStorage instead).
export const getReadingDirection = (slug: string): Promise<import('@encre-et-plume/shared').ReadingDirectionState> =>
  request(`/me/reading-progress/${encodeURIComponent(slug)}/direction`);

export const setReadingDirection = (slug: string, direction: import('@encre-et-plume/shared').ReadingDirection): Promise<void> =>
  request<void>(`/me/reading-progress/${encodeURIComponent(slug)}/direction`, { method: 'PUT', body: JSON.stringify({ direction }) });

export const markWorkRead = (slug: string): Promise<void> =>
  request<void>(`/me/reading-progress/${encodeURIComponent(slug)}/read`, { method: 'PUT' });

export const getWorkHidden = (slug: string): Promise<{ hidden: boolean }> =>
  request<{ hidden: boolean }>(`/me/hidden-works/${encodeURIComponent(slug)}`);

export const setWorkHidden = (slug: string, hidden: boolean): Promise<void> =>
  request<void>(`/me/hidden-works/${encodeURIComponent(slug)}`, { method: hidden ? 'PUT' : 'DELETE' });

// ─── Reading history & resume (DR-11) ─────────────────────────────────────────
import type { ReadingHistoryResponse, ReadingHistoryEntry } from '@encre-et-plume/shared';

export const getReadingHistory = (page = 1): Promise<ReadingHistoryResponse> =>
  request<ReadingHistoryResponse>(`/me/reading-history?page=${page}`);

export const getReadingHistoryForWork = (slug: string): Promise<ReadingHistoryEntry> =>
  request<ReadingHistoryEntry>(`/me/reading-history/${encodeURIComponent(slug)}`);

// ─── Illustration gallery "Galerie" (DR-5) ────────────────────────────────────
import type {
  GalleryListResponse,
  GalleryFeatureCard,
  GalleryPreview,
  GalleryIllustrationCard,
  IllustrationDetail,
} from '@encre-et-plume/shared';

export const getGallery = (query: URLSearchParams): Promise<GalleryListResponse> =>
  request<GalleryListResponse>(`/illustrations${query.toString() ? `?${query.toString()}` : ''}`);

export const getGalleryTrending = (): Promise<GalleryFeatureCard[]> =>
  request<GalleryFeatureCard[]>('/illustrations/trending');

export const getGalleryPreview = (id: string): Promise<GalleryPreview> =>
  request<GalleryPreview>(`/illustrations/${encodeURIComponent(id)}/preview`);

// ─── Illustration detail "Illustration" (DR-6) ────────────────────────────────
export const getIllustration = (id: string): Promise<IllustrationDetail> =>
  request<IllustrationDetail>(`/illustrations/${encodeURIComponent(id)}`);

export const getIllustrationMore = (id: string): Promise<GalleryIllustrationCard[]> =>
  request<GalleryIllustrationCard[]>(`/illustrations/${encodeURIComponent(id)}/more`);

// ─── "Ma liste & coups de cœur" (DR-8) ────────────────────────────────────────
import type { ListItemDto, LikedWorkDto } from '@encre-et-plume/shared';

export const getMyList = (): Promise<ListItemDto[]> => request<ListItemDto[]>('/me/list');

export const getMyLikes = (): Promise<LikedWorkDto[]> => request<LikedWorkDto[]>('/me/likes');

// removeFromMyList (DELETE /me/list/:slug) removed — DR-9 B5 consolidated unsave onto the
// counter-aware DELETE /reactions/save (below), the route this wrapper called no longer exists.

// Liked/saved ILLUSTRATIONS shown alongside works in the same tabs (DR-8/DR-9 addendum).
import type { LikedIllustrationDto } from '@encre-et-plume/shared';

export const getLikedIllustrations = (): Promise<LikedIllustrationDto[]> =>
  request<LikedIllustrationDto[]>('/me/illustrations/liked');

export const getSavedIllustrations = (): Promise<LikedIllustrationDto[]> =>
  request<LikedIllustrationDto[]>('/me/illustrations/saved');

// ─── Reactions ♥/★ (DR-9) ──────────────────────────────────────────────────────
import type { ReactionTargetType, ReactionToggleRequest, ReactionToggleResponse, ReactionStateResponse } from '@encre-et-plume/shared';

export const likeReaction = (body: ReactionToggleRequest): Promise<ReactionToggleResponse> =>
  request<ReactionToggleResponse>('/reactions/like', { method: 'POST', body: JSON.stringify(body) });

export const unlikeReaction = (body: ReactionToggleRequest): Promise<ReactionToggleResponse> =>
  request<ReactionToggleResponse>('/reactions/like', { method: 'DELETE', body: JSON.stringify(body) });

export const saveReaction = (body: ReactionToggleRequest): Promise<ReactionToggleResponse> =>
  request<ReactionToggleResponse>('/reactions/save', { method: 'POST', body: JSON.stringify(body) });

export const unsaveReaction = (body: ReactionToggleRequest): Promise<ReactionToggleResponse> =>
  request<ReactionToggleResponse>('/reactions/save', { method: 'DELETE', body: JSON.stringify(body) });

export const getReactionState = (targetType: ReactionTargetType, ids: string[]): Promise<ReactionStateResponse> =>
  ids.length === 0
    ? Promise.resolve({})
    : request<ReactionStateResponse>(`/reactions/state?targetType=${targetType}&ids=${ids.map(encodeURIComponent).join(',')}`);

// ─── Partner directory "Trouver un·e partenaire" (MC-1) ───────────────────────
import type { PartnersResponse, CallsResponse } from '@encre-et-plume/shared';

export const getPartners = (query: URLSearchParams): Promise<PartnersResponse> =>
  request<PartnersResponse>(`/partners${query.toString() ? `?${query.toString()}` : ''}`);

export const getCalls = (limit = 2): Promise<CallsResponse> =>
  request<CallsResponse>(`/calls?limit=${limit}`);

// ─── Appels à projets board (MC-4) ────────────────────────────────────────────
import type { CallsBoardQuery, CallsBoardResponse, CreateCallRequest, UpdateCallRequest, CallCard, CallDetail } from '@encre-et-plume/shared';

export const getCallsBoard = (query: CallsBoardQuery = {}): Promise<CallsBoardResponse> => {
  const q = new URLSearchParams();
  if (query.role) q.set('role', query.role);
  (query.genre ?? []).forEach((g) => q.append('genre', g));
  if (query.status) q.set('status', query.status);
  if (query.page) q.set('page', String(query.page));
  return request<CallsBoardResponse>(`/calls${q.toString() ? `?${q.toString()}` : ''}`);
};

// MC-4X: full call detail (GET /calls/:id) — samples gallery + PDF documents for the detail modal.
export const getCallDetail = (id: string): Promise<CallDetail> =>
  request<CallDetail>(`/calls/${encodeURIComponent(id)}`);

export const createCall = (body: CreateCallRequest): Promise<CallCard> =>
  request<CallCard>('/calls', { method: 'POST', body: JSON.stringify(body) });

// MC-7 round 3: owner call management. PATCH edits fields (open calls only); DELETE (204) removes it.
export const updateCall = (id: string, body: UpdateCallRequest): Promise<CallCard> =>
  request<CallCard>(`/calls/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });

export const deleteCall = (id: string): Promise<void> =>
  request<void>(`/calls/${encodeURIComponent(id)}`, { method: 'DELETE' });

// MC-4 amendment: owner ends a call early — PATCH /calls/:id { status: 'closed' }. Distinct from delete
// (delete stays blocked once an applicant is accepted; close-early is always available to the owner).
export const closeCall = (id: string): Promise<CallCard> =>
  request<CallCard>(`/calls/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'closed' }),
  });

// ─── Apply to a call "Candidater" (MC-5) ──────────────────────────────────────
import type { ApplyToCallRequest, ApplicationDto } from '@encre-et-plume/shared';

export const applyToCall = (callId: string, body: ApplyToCallRequest): Promise<ApplicationDto> =>
  request<ApplicationDto>(`/calls/${encodeURIComponent(callId)}/applications`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

// ─── Mes candidatures (MC-6) ──────────────────────────────────────────────────
import type { MyApplicationsQuery, MyApplicationsResponse, MyApplicationRow } from '@encre-et-plume/shared';

export const getMyApplications = (query: MyApplicationsQuery = {}): Promise<MyApplicationsResponse> => {
  const q = new URLSearchParams();
  if (query.status && query.status !== 'all') q.set('status', query.status);
  if (query.page && query.page > 1) q.set('page', String(query.page));
  return request<MyApplicationsResponse>(`/me/applications${q.toString() ? `?${q.toString()}` : ''}`);
};

// Withdraw a pending OR accepted application (204). Owner extension — DELETE /me/applications/:id.
export const withdrawApplication = (id: string): Promise<void> =>
  request<void>(`/me/applications/${encodeURIComponent(id)}`, { method: 'DELETE' });

// MC-6 amendment — view + edit the caller's own application.
import type { EditApplicationRequest } from '@encre-et-plume/shared';

// GET /me/applications/:id — the caller's application detail (message + all samples/documents).
export const getMyApplication = (id: string): Promise<MyApplicationRow> =>
  request<MyApplicationRow>(`/me/applications/${encodeURIComponent(id)}`);

// PATCH /me/applications/:id — edit message + samples (PENDING only server-side → 409 otherwise).
export const updateMyApplication = (id: string, body: EditApplicationRequest): Promise<MyApplicationRow> =>
  request<MyApplicationRow>(`/me/applications/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

// ─── Candidatures reçues "Mes appels à projets" (MC-7) ────────────────────────
import type { ReceivedApplicationsResponse } from '@encre-et-plume/shared';

export const getReceivedApplications = (): Promise<ReceivedApplicationsResponse> =>
  request<ReceivedApplicationsResponse>('/me/calls/applications');

export const decideApplication = (
  id: string,
  status: 'accepted' | 'rejected',
): Promise<ApplicationDto> =>
  request<ApplicationDto>(`/applications/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });

// MC-7 amendment: owner removes an applicant regardless of status (deletes the row; frees an accepted
// seat). Owner resolved server-side from call.authorId; non-owner → 404. Distinct from "Refuser".
export const removeApplicant = (id: string): Promise<void> =>
  request<void>(`/applications/${encodeURIComponent(id)}`, { method: 'DELETE' });

// ─── Match suggestions (MC-2) ─────────────────────────────────────────────────
import type { MatchSuggestionsResponse } from '@encre-et-plume/shared';

// Omit `limit` — the server default (4) is what the aside shows.
export const getMatchSuggestions = (limit?: number): Promise<MatchSuggestionsResponse> =>
  request<MatchSuggestionsResponse>(`/matches/suggestions${limit ? `?limit=${limit}` : ''}`);

// ─── Collaboration invitations "Proposer une collab" (MC-3) ───────────────────
import type {
  MyProjectsResponse,
  MyProjectsQuery,
  ArchiveProjectResponse,
  DeleteProjectRequest,
  DeleteProjectResponse,
  ProjectDeletionPreview,
  CreateInvitationRequest,
  CreateInvitationsResponse,
  InvitationDto,
  InvitationsResponse,
  InvitationDirection,
  RespondInvitationRequest,
  CreateProjectRequest,
  CreateProjectResponse,
  ProjectWorkspaceResponse,
  UpdateProjectInfoRequest,
  UpdateProjectInfoResponse,
  CreatePageRequest,
  UpdatePageRequest,
  UpdatePageStageRequest,
  WorkspacePage,
  PageStage,
} from '@encre-et-plume/shared';

// CS-1 — "Nouveau projet" wizard (manga/histoire). The Illustration(s) type routes to publishIllustration.
export const createProject = (body: CreateProjectRequest): Promise<CreateProjectResponse> =>
  request<CreateProjectResponse>('/projects', { method: 'POST', body: JSON.stringify(body) });

// ─── CS-2 · project workspace "Espace projet" ────────────────────────────────
export const getProjectWorkspace = (slug: string): Promise<ProjectWorkspaceResponse> =>
  request<ProjectWorkspaceResponse>(`/projects/${encodeURIComponent(slug)}`);

export const updateProjectInfo = (
  slug: string,
  body: UpdateProjectInfoRequest,
): Promise<UpdateProjectInfoResponse> =>
  request<UpdateProjectInfoResponse>(`/projects/${encodeURIComponent(slug)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

// Studio 3A « Archiver » / « Restaurer » (leadership only, gated server-side).
export const archiveProject = (slug: string): Promise<ArchiveProjectResponse> =>
  request<ArchiveProjectResponse>(`/projects/${encodeURIComponent(slug)}/archive`, { method: 'POST' });
// CS-16 « Supprimer le projet » (soft delete, purged after 30 days, no restore) — leader-only, gated server-side.
// The body (typed title, readers acknowledgement) is re-checked by the server; the preview feeds the confirm dialog.
export const deleteProject = (slug: string, body: DeleteProjectRequest): Promise<DeleteProjectResponse> =>
  request<DeleteProjectResponse>(`/projects/${encodeURIComponent(slug)}`, { method: 'DELETE', body: JSON.stringify(body) });
export const getProjectDeletionPreview = (slug: string): Promise<ProjectDeletionPreview> =>
  request<ProjectDeletionPreview>(`/projects/${encodeURIComponent(slug)}/deletion`);
export const restoreProject = (slug: string): Promise<ArchiveProjectResponse> =>
  request<ArchiveProjectResponse>(`/projects/${encodeURIComponent(slug)}/archive`, { method: 'DELETE' });

export const createPage = (slug: string, body: CreatePageRequest): Promise<WorkspacePage> =>
  request<WorkspacePage>(`/projects/${encodeURIComponent(slug)}/pages`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const updatePage = (id: string, body: UpdatePageRequest): Promise<WorkspacePage> =>
  request<WorkspacePage>(`/pages/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

export const deletePage = (id: string): Promise<void> =>
  request<void>(`/pages/${encodeURIComponent(id)}`, { method: 'DELETE' });

// CS-20 — the scenario handoff pin. Both return the refreshed card, so the board clears the banner
// without a second read. The pin is CREATED implicitly by `updatePageStage` (leaving Scénario).
export const acknowledgeHandoff = (pageId: string): Promise<WorkspacePage> =>
  request<WorkspacePage>(`/pages/${encodeURIComponent(pageId)}/handoff/acknowledge`, { method: 'POST' });

export const deleteHandoff = (pageId: string): Promise<WorkspacePage> =>
  request<WorkspacePage>(`/pages/${encodeURIComponent(pageId)}/handoff`, { method: 'DELETE' });

export const updatePageStage = (id: string, stage: PageStage): Promise<WorkspacePage> =>
  request<WorkspacePage>(`/pages/${encodeURIComponent(id)}/stage`, {
    method: 'PATCH',
    body: JSON.stringify({ stage } satisfies UpdatePageStageRequest),
  });

// Studio 2C « Relais » — the journal (newest first, cursor-paginated) and « Relancer » (429 within the hour).
import type { RelayJournalResponse } from '@encre-et-plume/shared';
export const getRelay = (slug: string, chapterId?: string, cursor?: string): Promise<RelayJournalResponse> => {
  const q = new URLSearchParams();
  if (chapterId) q.set('chapterId', chapterId);
  if (cursor) q.set('cursor', cursor);
  return request(`/projects/${encodeURIComponent(slug)}/relay${q.size ? `?${q}` : ''}`);
};

export const nudgePage = (pageId: string): Promise<void> =>
  request<void>(`/pages/${encodeURIComponent(pageId)}/nudge`, { method: 'POST' });

// ─── CS-2 card-modal extension: detail, labels, checklist, comments ────────────
import type {
  PageDetailResponse,
  ProjectLabelItem,
  CreateLabelRequest,
  UpdateLabelRequest,
  PageChecklistItemDto,
  CreateChecklistItemRequest,
  UpdateChecklistItemRequest,
  PageCommentItem,
  CreatePageCommentRequest,
  UpdatePageCommentRequest,
} from '@encre-et-plume/shared';

export const getPageDetail = (id: string): Promise<PageDetailResponse> =>
  request<PageDetailResponse>(`/pages/${encodeURIComponent(id)}`);

export const getProjectLabels = (slug: string): Promise<ProjectLabelItem[]> =>
  request<ProjectLabelItem[]>(`/projects/${encodeURIComponent(slug)}/labels`);

export const createProjectLabel = (slug: string, body: CreateLabelRequest): Promise<ProjectLabelItem> =>
  request<ProjectLabelItem>(`/projects/${encodeURIComponent(slug)}/labels`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const updateProjectLabel = (id: string, body: UpdateLabelRequest): Promise<ProjectLabelItem> =>
  request<ProjectLabelItem>(`/labels/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

export const deleteProjectLabel = (id: string): Promise<void> =>
  request<void>(`/labels/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const addChecklistItem = (pageId: string, body: CreateChecklistItemRequest): Promise<PageChecklistItemDto> =>
  request<PageChecklistItemDto>(`/pages/${encodeURIComponent(pageId)}/checklist`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const updateChecklistItem = (itemId: string, body: UpdateChecklistItemRequest): Promise<PageChecklistItemDto> =>
  request<PageChecklistItemDto>(`/checklist/${encodeURIComponent(itemId)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

export const deleteChecklistItem = (itemId: string): Promise<void> =>
  request<void>(`/checklist/${encodeURIComponent(itemId)}`, { method: 'DELETE' });

export const addPageComment = (pageId: string, body: CreatePageCommentRequest): Promise<PageCommentItem> =>
  request<PageCommentItem>(`/pages/${encodeURIComponent(pageId)}/comments`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const updatePageComment = (id: string, body: UpdatePageCommentRequest): Promise<PageCommentItem> =>
  request<PageCommentItem>(`/comments/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

export const deletePageComment = (id: string): Promise<void> =>
  request<void>(`/comments/${encodeURIComponent(id)}`, { method: 'DELETE' });

// ─── CS-3 · project assets (versioned files) ─────────────────────────────────
import type {
  AssetItem,
  AssetListQuery,
  AssetListResponse,
  CreateAssetRequest,
  CreateAssetFromUrlRequest,
  AddAssetVersionRequest,
  AssetVersionItem,
  AssetPreviewResponse,
  AssetHistoryResponse,
  AssetUsageResponse,
  LinkAssetRequest,
} from '@encre-et-plume/shared';

export const listProjectAssets = (slug: string, q: AssetListQuery = {}): Promise<AssetListResponse> => {
  const p = new URLSearchParams();
  if (q.type) p.set('type', q.type);
  if (q.pageId) p.set('pageId', q.pageId);
  if (q.q) p.set('q', q.q);
  if (q.sort && q.sort !== 'recent') p.set('sort', q.sort);
  if (q.page && q.page > 1) p.set('page', String(q.page));
  if (q.chapterId) p.set('chapterId', q.chapterId);
  if (q.kind) p.set('kind', q.kind);
  const qs = p.toString();
  return request<AssetListResponse>(`/projects/${encodeURIComponent(slug)}/assets${qs ? `?${qs}` : ''}`);
};

// Studio 5A « Versions précédentes » — the non-current versions of the chapter's files.
export const listAssetHistory = (
  slug: string,
  q: Pick<AssetListQuery, 'chapterId' | 'kind' | 'page'> = {},
): Promise<AssetHistoryResponse> => {
  const p = new URLSearchParams();
  if (q.chapterId) p.set('chapterId', q.chapterId);
  if (q.kind) p.set('kind', q.kind);
  if (q.page && q.page > 1) p.set('page', String(q.page));
  const qs = p.toString();
  return request<AssetHistoryResponse>(`/projects/${encodeURIComponent(slug)}/assets/history${qs ? `?${qs}` : ''}`);
};

// Studio 5A « Espace du projet » — bytes per kind against the quota.
export const getAssetUsage = (slug: string): Promise<AssetUsageResponse> =>
  request<AssetUsageResponse>(`/projects/${encodeURIComponent(slug)}/assets/usage`);

export const createProjectAsset = (slug: string, body: CreateAssetRequest): Promise<AssetItem> =>
  request<AssetItem>(`/projects/${encodeURIComponent(slug)}/assets`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

// ─── CS-9 5F « Exporter » / CS-12 « Dupliquer », « Importer » · background project jobs ──────

export const createProjectExport = (slug: string, body: CreateProjectExportRequest): Promise<ProjectJobItem> =>
  request<ProjectJobItem>(`/projects/${encodeURIComponent(slug)}/exports`, { method: 'POST', body: JSON.stringify(body) });

export const getProjectJob = (id: string): Promise<ProjectJobItem> => request<ProjectJobItem>(`/project-jobs/${encodeURIComponent(id)}`);

// CS-12 Projets « Dupliquer » (any member: a private solo draft) and « Importer » (planche images → a project):
// both answer a job, like an export.
export const duplicateProject = (slug: string): Promise<ProjectJobItem> =>
  request<ProjectJobItem>(`/projects/${encodeURIComponent(slug)}/duplicate`, { method: 'POST' });

export const importProject = (body: ImportProjectRequest): Promise<ProjectJobItem> =>
  request<ProjectJobItem>('/projects/import', { method: 'POST', body: JSON.stringify(body) });

export const createProjectAssetFromUrl = (
  slug: string,
  body: CreateAssetFromUrlRequest,
): Promise<AssetItem> =>
  request<AssetItem>(`/projects/${encodeURIComponent(slug)}/assets/from-url`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const addAssetVersion = (
  slug: string,
  assetId: string,
  body: AddAssetVersionRequest,
): Promise<AssetItem> =>
  request<AssetItem>(`/projects/${encodeURIComponent(slug)}/assets/${encodeURIComponent(assetId)}/versions`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const getAssetVersions = (assetId: string): Promise<AssetVersionItem[]> =>
  request<AssetVersionItem[]>(`/assets/${encodeURIComponent(assetId)}/versions`);

export const getAssetPreview = (assetId: string): Promise<AssetPreviewResponse> =>
  request<AssetPreviewResponse>(`/assets/${encodeURIComponent(assetId)}/preview`);

// Repoint the asset's active/current version to an existing version (member-gated). Returns the
// refreshed AssetItem — currentVersion/size follow the switch, so the card/grid/badge re-derive.
export const setAssetActiveVersion = (assetId: string, version: number): Promise<AssetItem> =>
  request<AssetItem>(`/assets/${encodeURIComponent(assetId)}/active-version`, {
    method: 'POST',
    body: JSON.stringify({ version }),
  });

// CS-18: remove one version (author or project leader). Returns the asset, head repointed when it was the active one.
export const deleteAssetVersion = (assetId: string, version: number): Promise<AssetItem> =>
  request<AssetItem>(`/assets/${encodeURIComponent(assetId)}/versions/${version}`, { method: 'DELETE' });

// CS-19: a « Fusion » holder integrates a proposed version — it becomes the head. Idempotent.
export const integrateAssetVersion = (assetId: string, version: number): Promise<AssetItem> =>
  request<AssetItem>(`/assets/${encodeURIComponent(assetId)}/versions/${version}/integrate`, { method: 'POST' });

// CS-19: a « Fusion » holder rejects (or the proposer withdraws) a proposed version — row + file deleted.
export const rejectAssetVersion = (assetId: string, version: number): Promise<AssetItem> =>
  request<AssetItem>(`/assets/${encodeURIComponent(assetId)}/versions/${version}/reject`, { method: 'POST' });

// CS-19 Q3: a planche link proposed without « Fusion »: a Fusion holder integrates it (it becomes a real link)…
export const integrateAssetLink = (assetId: string, pageId: string): Promise<AssetItem> =>
  request<AssetItem>(`/assets/${encodeURIComponent(assetId)}/links/${encodeURIComponent(pageId)}/integrate`, { method: 'POST' });

// …or rejects it (the proposer may withdraw it); the file stays in Fichiers.
export const rejectAssetLink = (assetId: string, pageId: string): Promise<AssetItem> =>
  request<AssetItem>(`/assets/${encodeURIComponent(assetId)}/links/${encodeURIComponent(pageId)}/reject`, { method: 'POST' });

export const linkAssetToPage = (assetId: string, body: LinkAssetRequest): Promise<AssetItem> =>
  request<AssetItem>(`/assets/${encodeURIComponent(assetId)}/link`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

// Detach an asset from ONE card (member-gated, per-card unlink). Returns the refreshed AssetItem —
// its other cards keep the link (linkedPages drops only this pageId).
export const unlinkAssetFromPage = (assetId: string, pageId: string): Promise<AssetItem> =>
  request<AssetItem>(
    `/assets/${encodeURIComponent(assetId)}/link?pageId=${encodeURIComponent(pageId)}`,
    { method: 'DELETE' },
  );

// Hard-delete an asset + its whole version chain (member-gated). 204, no body.
export const deleteAsset = (assetId: string): Promise<void> =>
  request<void>(`/assets/${encodeURIComponent(assetId)}`, { method: 'DELETE' });

// No-arg call keeps hitting the legacy picker mode (MC-3 InviteModal / MC-4 PostCallModal, unchanged).
// The CS-12 dashboard passes { scope: 'all', q, status, page } for the merged projects+collections list.
export const getMyProjects = (params?: MyProjectsQuery): Promise<MyProjectsResponse> => {
  if (!params) return request<MyProjectsResponse>('/projects/mine');
  const p = new URLSearchParams();
  if (params.scope) p.set('scope', params.scope);
  if (params.q) p.set('q', params.q);
  if (params.status && params.status !== 'tous') p.set('status', params.status);
  if (params.type && params.type !== 'tous') p.set('type', params.type);
  if (params.page && params.page > 1) p.set('page', String(params.page));
  if (params.sort) p.set('sort', params.sort);
  if (params.archived) p.set('archived', '1');
  if (params.deleted) p.set('deleted', '1');
  const qs = p.toString();
  return request<MyProjectsResponse>(`/projects/mine${qs ? `?${qs}` : ''}`);
};

export const createInvitation = (
  body: CreateInvitationRequest,
): Promise<CreateInvitationsResponse> =>
  request<CreateInvitationsResponse>('/invitations', { method: 'POST', body: JSON.stringify(body) });

// MC-3 Mode B « Rejoindre ce projet »: the whole team is told, every leader decides.
export const requestToJoin = (workId: string, message?: string): Promise<InvitationDto> =>
  request<InvitationDto>('/invitations', {
    method: 'POST',
    body: JSON.stringify({ kind: 'join', workId, ...(message ? { message } : {}) } satisfies CreateInvitationRequest),
  });

export const listInvitations = (
  direction: InvitationDirection,
  page?: number,
  pageSize?: number,
): Promise<InvitationsResponse> => {
  const q = new URLSearchParams({ direction });
  if (page) q.set('page', String(page));
  if (pageSize) q.set('pageSize', String(pageSize));
  return request<InvitationsResponse>(`/invitations?${q.toString()}`);
};

export const respondInvitation = (
  id: string,
  status: RespondInvitationRequest['status'],
): Promise<InvitationDto> =>
  request<InvitationDto>(`/invitations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status } satisfies RespondInvitationRequest),
  });

// ─── Contacts & connexions (MC-8) ─────────────────────────────────────────────
import type {
  ContactsResponse,
  ConnectionRequestsResponse,
  ConnectionRequestDirection,
  CreateConnectionRequestBody,
  DecideConnectionRequestBody,
  ConnectionRequestDto,
  ConnectionSuggestionsResponse,
  PeopleSearchResponse,
  PresenceResponse,
} from '@encre-et-plume/shared';

export const getContacts = (): Promise<ContactsResponse> =>
  request<ContactsResponse>('/contacts');

export const removeContact = (userId: string): Promise<void> =>
  request<void>(`/contacts/${encodeURIComponent(userId)}`, { method: 'DELETE' });

export const getConnectionRequests = (
  direction?: ConnectionRequestDirection,
): Promise<ConnectionRequestsResponse> =>
  request<ConnectionRequestsResponse>(
    `/connections/requests${direction === 'outgoing' ? '?direction=outgoing' : ''}`,
  );

export const sendConnectionRequest = (toUser: string): Promise<ConnectionRequestDto> =>
  request<ConnectionRequestDto>('/connections/requests', {
    method: 'POST',
    body: JSON.stringify({ toUser } satisfies CreateConnectionRequestBody),
  });

// MC-8 (D12): withdraw the viewer's pending outgoing request to a target user.
export const withdrawConnectionRequest = (userId: string): Promise<void> =>
  request<void>(`/connections/requests/sent/${encodeURIComponent(userId)}`, { method: 'DELETE' });

export const decideConnectionRequest = (
  id: string,
  status: DecideConnectionRequestBody['status'],
): Promise<ConnectionRequestDto> =>
  request<ConnectionRequestDto>(`/connections/requests/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status } satisfies DecideConnectionRequestBody),
  });

export const getConnectionSuggestions = (): Promise<ConnectionSuggestionsResponse> =>
  request<ConnectionSuggestionsResponse>('/connections/suggestions');

export const searchPeople = (q: string): Promise<PeopleSearchResponse> =>
  request<PeopleSearchResponse>(`/people/search?q=${encodeURIComponent(q)}`);

export const getPresence = (userIds: string[]): Promise<PresenceResponse> =>
  userIds.length === 0
    ? Promise.resolve({ items: [] })
    : request<PresenceResponse>(`/presence?userIds=${userIds.map(encodeURIComponent).join(',')}`);

// ─── Messaging (MC-9) ─────────────────────────────────────────────────────────
import type {
  ConversationsResponse,
  MessagesPage,
  MessageDto,
  SendMessageRequest,
  CreateConversationRequest,
  ConversationItem,
  ConversationRequestAction,
  MarkReadResponse,
} from '@encre-et-plume/shared';

// MC-9 delta: `filter=requests` returns the viewer's incoming pending DM requests (Demandes tab).
export const getConversations = (
  cursor?: string,
  filter?: 'requests',
): Promise<ConversationsResponse> => {
  const q = new URLSearchParams();
  if (cursor) q.set('cursor', cursor);
  if (filter) q.set('filter', filter);
  return request<ConversationsResponse>(`/conversations${q.toString() ? `?${q}` : ''}`);
};

// MC-9 delta: recipient accepts/declines a DM request → PATCH /conversations/:id/request.
export const respondConversationRequest = (
  conversationId: string,
  action: ConversationRequestAction,
): Promise<ConversationItem> =>
  request<ConversationItem>(`/conversations/${encodeURIComponent(conversationId)}/request`, {
    method: 'PATCH',
    body: JSON.stringify({ action }),
  });

export const getMessages = (conversationId: string, cursor?: string): Promise<MessagesPage> =>
  request<MessagesPage>(
    `/conversations/${encodeURIComponent(conversationId)}/messages${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
  );

export const sendMessage = (conversationId: string, body: SendMessageRequest): Promise<MessageDto> =>
  request<MessageDto>(`/conversations/${encodeURIComponent(conversationId)}/messages`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const createConversation = (body: CreateConversationRequest): Promise<ConversationItem> =>
  request<ConversationItem>('/conversations', { method: 'POST', body: JSON.stringify(body) });

// Follow-up 5b: set (or clear, with '') a group's name after creation. Creator-only, server-enforced.
export const renameConversation = (conversationId: string, name: string): Promise<ConversationItem> =>
  request<ConversationItem>(`/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  });

export const markConversationRead = (conversationId: string): Promise<MarkReadResponse> =>
  request<MarkReadResponse>(`/conversations/${encodeURIComponent(conversationId)}/read`, { method: 'POST' });

// ─── MC-12 group management (standalone groups) ─────────────────────────────────
export const addGroupParticipant = (conversationId: string, accountId: string): Promise<ConversationItem> =>
  request<ConversationItem>(`/conversations/${encodeURIComponent(conversationId)}/participants`, {
    method: 'POST',
    body: JSON.stringify({ accountId }),
  });

export const removeGroupParticipant = (conversationId: string, accountId: string): Promise<ConversationItem> =>
  request<ConversationItem>(
    `/conversations/${encodeURIComponent(conversationId)}/participants/${encodeURIComponent(accountId)}`,
    { method: 'DELETE' },
  );

export const leaveGroup = (conversationId: string): Promise<void> =>
  request<void>(`/conversations/${encodeURIComponent(conversationId)}/participants/me`, { method: 'DELETE' });

// ─── Salon "Le Comptoir" (MC-11) ────────────────────────────────────────────────
import type {
  SalonSummary,
  SalonMessagesPage,
  SalonMessageDto,
  SalonMembershipResponse,
  SalonOnlineResponse,
  SalonPresenceResponse,
  AccountSearchResponse,
} from '@encre-et-plume/shared';

export const getSalon = (): Promise<SalonSummary> => request<SalonSummary>('/salon');

// MC-13: the live Comptoir room roster (who is currently in the room).
export const getSalonPresence = (): Promise<SalonPresenceResponse> =>
  request<SalonPresenceResponse>('/salon/presence');

// MC-13: reachable-user search for both group pickers (contacts OR dmPolicy ∈ {anyone, requests}).
export const searchAccounts = (q: string): Promise<AccountSearchResponse> =>
  request<AccountSearchResponse>(`/accounts/search?q=${encodeURIComponent(q)}`);

export const getSalonMessages = (cursor?: string): Promise<SalonMessagesPage> =>
  request<SalonMessagesPage>(`/salon/messages${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);

export const getSalonOnline = (): Promise<SalonOnlineResponse> =>
  request<SalonOnlineResponse>('/salon/online');

export const joinSalon = (): Promise<SalonMembershipResponse> =>
  request<SalonMembershipResponse>('/salon/join', { method: 'POST' });

export const leaveSalon = (): Promise<SalonMembershipResponse> =>
  request<SalonMembershipResponse>('/salon/leave', { method: 'POST' });

/** MC-15: `replyToId` quotes another SALON message (a target elsewhere is a 400). */
export const sendSalonMessage = (body: string, replyToId?: string): Promise<SalonMessageDto> =>
  request<SalonMessageDto>('/salon/messages', {
    method: 'POST',
    body: JSON.stringify({ body, ...(replyToId ? { replyToId } : {}) }),
  });

export const markSalonRead = (): Promise<MarkReadResponse> =>
  request<MarkReadResponse>('/salon/read', { method: 'POST' });

// ─── Blocks & mute (MC-10) ─────────────────────────────────────────────────────
import type { BlockKind, BlockDto, BlocksResponse, CreateBlockRequest } from '@encre-et-plume/shared';

export const getMyBlocks = (): Promise<BlocksResponse> => request<BlocksResponse>('/me/blocks');

export const createBlock = (body: CreateBlockRequest): Promise<BlockDto> =>
  request<BlockDto>('/me/blocks', { method: 'POST', body: JSON.stringify(body) });

export const deleteBlock = (userId: string, kind: BlockKind): Promise<void> =>
  request<void>(`/me/blocks/${encodeURIComponent(userId)}?kind=${kind}`, { method: 'DELETE' });

// ─── Illustration collections "Collection" (DR-12) ────────────────────────────
import type {
  CollectionSummary,
  CollectionDetail,
  CollectionsListResponse,
  CreateCollectionRequest,
  UpdateCollectionRequest,
  ReorderCollectionRequest,
  AddCollectionIllustrationRequest,
  ProfileCollectionsResponse,
  PublishIllustrationRequest,
  PublishIllustrationResponse,
  UpdateIllustrationRequest,
} from '@encre-et-plume/shared';

export const createCollection = (body: CreateCollectionRequest): Promise<CollectionSummary> =>
  request<CollectionSummary>('/collections', { method: 'POST', body: JSON.stringify(body) });

export const getMyCollections = (): Promise<CollectionSummary[]> =>
  request<CollectionSummary[]>('/collections/mine');

export const getCollection = (idOrSlug: string): Promise<CollectionDetail> =>
  request<CollectionDetail>(`/collections/${encodeURIComponent(idOrSlug)}`);

export const updateCollection = (id: string, body: UpdateCollectionRequest): Promise<CollectionDetail> =>
  request<CollectionDetail>(`/collections/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });

export const deleteCollection = (id: string): Promise<void> =>
  request<void>(`/collections/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const addCollectionIllustration = (id: string, illustrationId: string): Promise<CollectionDetail> =>
  request<CollectionDetail>(`/collections/${encodeURIComponent(id)}/illustrations`, {
    method: 'POST',
    body: JSON.stringify({ illustrationId } satisfies AddCollectionIllustrationRequest),
  });

export const removeCollectionIllustration = (id: string, illustrationId: string): Promise<void> =>
  request<void>(`/collections/${encodeURIComponent(id)}/illustrations/${encodeURIComponent(illustrationId)}`, {
    method: 'DELETE',
  });

export const reorderCollection = (id: string, illustrationIds: string[]): Promise<CollectionDetail> =>
  request<CollectionDetail>(`/collections/${encodeURIComponent(id)}/order`, {
    method: 'PATCH',
    body: JSON.stringify({ illustrationIds } satisfies ReorderCollectionRequest),
  });

export const publishIllustration = (body: PublishIllustrationRequest): Promise<PublishIllustrationResponse> =>
  request<PublishIllustrationResponse>('/illustrations', { method: 'POST', body: JSON.stringify(body) });

export const getMyIllustrations = (): Promise<GalleryIllustrationCard[]> =>
  request<GalleryIllustrationCard[]>('/illustrations/mine');

export const getProfileCollections = (slug: string): Promise<ProfileCollectionsResponse> =>
  request<ProfileCollectionsResponse>(`/profiles/${encodeURIComponent(slug)}/collections`);

// DR-12 iter2 FE-8 — public "Collections" facet of the Galerie (q/tags/genre/page → collection cards).
export const getCollectionsList = (params: URLSearchParams): Promise<CollectionsListResponse> =>
  request<CollectionsListResponse>(`/collections?${params.toString()}`);

// DR-12 iter3 FE-13 — owner-only illustration edit (partial: title/category/description/hashtags/
// tools/license/visibility). Returns the full updated IllustrationDetail (D20).
export const updateIllustration = (
  id: string,
  body: UpdateIllustrationRequest,
): Promise<IllustrationDetail> =>
  request<IllustrationDetail>(`/illustrations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

export const deleteIllustration = (id: string): Promise<void> =>
  request<void>(`/illustrations/${encodeURIComponent(id)}`, { method: 'DELETE' });

// ─── Collaborative scenario editor "Éditeur" (CS-4) ───────────────────────────
import type {
  EditorDocumentResponse,
  AutosaveDocumentRequest,
  AutosaveDocumentResponse,
  SnapshotVersionRequest,
  SnapshotVersionResponse,
  CaseCommentDto,
  CreateCaseCommentRequest,
  DeleteCaseCommentResponse,
  SharePageResponse,
} from '@encre-et-plume/shared';

// D9 — an optional `?asset=<id>` overrides the card's default linked scenario so the file dropdown /
// CardModal "Éditer" / import can open a CHOSEN scenario/texte asset into the editor.
const assetQuery = (assetId?: string) => (assetId ? `?asset=${encodeURIComponent(assetId)}` : '');

export const getEditorDocument = (pageId: string, assetId?: string): Promise<EditorDocumentResponse> =>
  request<EditorDocumentResponse>(`/pages/${encodeURIComponent(pageId)}/document${assetQuery(assetId)}`);

export const autosaveEditorDocument = (
  pageId: string,
  body: AutosaveDocumentRequest,
  assetId?: string,
): Promise<AutosaveDocumentResponse> =>
  request<AutosaveDocumentResponse>(`/pages/${encodeURIComponent(pageId)}/document${assetQuery(assetId)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

export const snapshotEditorVersion = (
  pageId: string,
  body: SnapshotVersionRequest,
  assetId?: string,
): Promise<SnapshotVersionResponse> =>
  request<SnapshotVersionResponse>(`/pages/${encodeURIComponent(pageId)}/document/versions${assetQuery(assetId)}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const addCaseComment = (
  pageId: string,
  caseNo: number,
  body: CreateCaseCommentRequest,
  assetId?: string,
): Promise<CaseCommentDto> =>
  request<CaseCommentDto>(`/pages/${encodeURIComponent(pageId)}/cases/${caseNo}/comments${assetQuery(assetId)}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

// CS-15 — author-only delete of a scenario comment (same `?asset=` override the editor opened with).
export const deleteCaseComment = (
  pageId: string,
  commentId: string,
  assetId?: string,
): Promise<DeleteCaseCommentResponse> =>
  request<DeleteCaseCommentResponse>(
    `/pages/${encodeURIComponent(pageId)}/document/comments/${encodeURIComponent(commentId)}${assetQuery(assetId)}`,
    { method: 'DELETE' },
  );

export const sharePage = (pageId: string): Promise<SharePageResponse> =>
  request<SharePageResponse>(`/pages/${encodeURIComponent(pageId)}/share`, { method: 'POST' });

// Studio 2B — the chapter's continuous scenario (same document store, scoped by chapter).
import type { ChapterScenarioResponse, ScenarioVersionHtmlResponse } from '@encre-et-plume/shared';
const chapterScenario = (chapterId: string) => `/chapters/${encodeURIComponent(chapterId)}/scenario`;
export const getChapterScenario = (chapterId: string): Promise<ChapterScenarioResponse> =>
  request<ChapterScenarioResponse>(chapterScenario(chapterId));
export const autosaveChapterScenario = (chapterId: string, body: AutosaveDocumentRequest): Promise<AutosaveDocumentResponse> =>
  request<AutosaveDocumentResponse>(chapterScenario(chapterId), { method: 'PATCH', body: JSON.stringify(body) });
export const snapshotChapterScenario = (chapterId: string, body: SnapshotVersionRequest): Promise<SnapshotVersionResponse> =>
  request<SnapshotVersionResponse>(`${chapterScenario(chapterId)}/versions`, { method: 'POST', body: JSON.stringify(body) });
export const getChapterScenarioVersion = (chapterId: string, version: number): Promise<ScenarioVersionHtmlResponse> =>
  request<ScenarioVersionHtmlResponse>(`${chapterScenario(chapterId)}/versions/${version}`);
export const addChapterScenarioComment = (chapterId: string, caseNo: number, body: CreateCaseCommentRequest): Promise<CaseCommentDto> =>
  request<CaseCommentDto>(`${chapterScenario(chapterId)}/cases/${caseNo}/comments`, { method: 'POST', body: JSON.stringify(body) });
export const deleteChapterScenarioComment = (chapterId: string, commentId: string): Promise<DeleteCaseCommentResponse> =>
  request<DeleteCaseCommentResponse>(`${chapterScenario(chapterId)}/comments/${encodeURIComponent(commentId)}`, { method: 'DELETE' });
// Studio 1B « Découper depuis le scénario du chapitre »: the proposal, then the cut.
import type { ApplyDecoupageRequest, DecoupageProposal, DecoupageResult } from '@encre-et-plume/shared';
export const getDecoupage = (chapterId: string): Promise<DecoupageProposal> => request<DecoupageProposal>(`${chapterScenario(chapterId)}/decoupage`);
export const applyDecoupage = (chapterId: string, body: ApplyDecoupageRequest): Promise<DecoupageResult> =>
  request<DecoupageResult>(`${chapterScenario(chapterId)}/decoupage`, { method: 'POST', body: JSON.stringify(body) });

// ─── CS-5 Révision & corrections ──────────────────────────────────────────────
import type {
  ReviewPayload,
  CorrectionDto,
  CreateCorrectionRequest,
  UpdateCorrectionRequest,
  CorrectionListQuery,
  CorrectionListResponse,
  CorrectionLocationResponse,
  ValidateReviewResponse,
} from '@encre-et-plume/shared';

// Two-version review payload. `file` picks the reviewed asset; `from`/`to` override the auto-picked
// filedAgainstVersion↔head pair. All params optional (server auto-selects).
export const getReview = (
  pageId: string,
  opts?: { file?: string; from?: number; to?: number },
): Promise<ReviewPayload> => {
  const q = new URLSearchParams();
  if (opts?.file) q.set('file', opts.file);
  if (opts?.from != null) q.set('from', String(opts.from));
  if (opts?.to != null) q.set('to', String(opts.to));
  const qs = q.toString();
  return request<ReviewPayload>(`/pages/${encodeURIComponent(pageId)}/review${qs ? `?${qs}` : ''}`);
};

export const createCorrection = (pageId: string, body: CreateCorrectionRequest): Promise<CorrectionDto> =>
  request<CorrectionDto>(`/pages/${encodeURIComponent(pageId)}/corrections`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const listCorrections = (pageId: string, query?: CorrectionListQuery): Promise<CorrectionListResponse> => {
  const q = new URLSearchParams();
  if (query?.type) q.set('type', query.type);
  if (query?.status) q.set('status', query.status);
  if (query?.page != null) q.set('page', String(query.page));
  const qs = q.toString();
  return request<CorrectionListResponse>(
    `/pages/${encodeURIComponent(pageId)}/corrections${qs ? `?${qs}` : ''}`,
  );
};

export const updateCorrection = (id: string, body: UpdateCorrectionRequest): Promise<CorrectionDto> =>
  request<CorrectionDto>(`/corrections/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

// CS-24 — the filer acknowledges a fix someone else marked corrigé (403 for anyone else, 409 when
// the correction is not corrigé, idempotent).
export const verifyCorrection = (id: string): Promise<CorrectionDto> =>
  request<CorrectionDto>(`/corrections/${encodeURIComponent(id)}/verify`, { method: 'POST' });
// Studio 1D « Répondre »: a reply in the thread under a correction.
import type { CorrectionReplyDto, CreateCorrectionReplyRequest } from '@encre-et-plume/shared';
export const replyToCorrection = (id: string, body: CreateCorrectionReplyRequest): Promise<CorrectionReplyDto> =>
  request<CorrectionReplyDto>(`/corrections/${encodeURIComponent(id)}/replies`, { method: 'POST', body: JSON.stringify(body) });
import type { CorrectionRepliesResponse } from '@encre-et-plume/shared';
export const listCorrectionReplies = (id: string, cursor?: string): Promise<CorrectionRepliesResponse> =>
  request<CorrectionRepliesResponse>(`/corrections/${encodeURIComponent(id)}/replies${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);

// CS-24 — resolve a notification's bare uuid refId to the review screen that shows it (404 when the
// id is not a correction, which is how the resolver route falls back to /projets).
export const getCorrectionLocation = (id: string): Promise<CorrectionLocationResponse> =>
  request<CorrectionLocationResponse>(`/corrections/${encodeURIComponent(id)}/location`);

export const deleteCorrection = (id: string): Promise<void> =>
  request<void>(`/corrections/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const validateReview = (pageId: string): Promise<ValidateReviewResponse> =>
  request<ValidateReviewResponse>(`/pages/${encodeURIComponent(pageId)}/review/validate`, { method: 'POST' });

// ─── Support & contact (F-21) ─────────────────────────────────────────────────
import type { CreateSupportTicketRequest, CreateSupportTicketResponse } from '@encre-et-plume/shared';

export const createSupportTicket = (
  body: CreateSupportTicketRequest,
): Promise<CreateSupportTicketResponse> =>
  request<CreateSupportTicketResponse>('/support/tickets', {
    method: 'POST',
    body: JSON.stringify(body),
  });

// ─── CS-10 · "Gérer le groupe" — roles, permissions, revenue split ────────────
import type {
  GroupMembersResponse,
  GroupProposalLocationResponse,
  ProposalAnswer,
  SplitHistoryResponse,
  UpdateGroupMemberRequest,
  UpdateRevenueSplitRequest,
} from '@encre-et-plume/shared';

// CS-11 « Droits & licence » (Gérer le groupe).
export const getRights = (slug: string): Promise<RightsResponse> => request<RightsResponse>(`/projects/${encodeURIComponent(slug)}/rights`);
export const updateRights = (slug: string, body: UpdateRightsRequest): Promise<RightsResponse> =>
  request<RightsResponse>(`/projects/${encodeURIComponent(slug)}/rights`, { method: 'PATCH', body: JSON.stringify(body) });
export const getRightsLocation = (agreementId: string): Promise<RightsLocationResponse> =>
  request<RightsLocationResponse>(`/rights/${encodeURIComponent(agreementId)}/location`);
export const getRightsVersions = (slug: string, before?: number): Promise<RightsVersionsResponse> =>
  request<RightsVersionsResponse>(`/projects/${encodeURIComponent(slug)}/rights/versions${before ? `?before=${before}` : ''}`);
export const consentRights = (slug: string, version: number): Promise<RightsResponse> =>
  request<RightsResponse>(`/projects/${encodeURIComponent(slug)}/rights/consent`, { method: 'POST', body: JSON.stringify({ version }) });

export const getGroupMembers = (slug: string): Promise<GroupMembersResponse> =>
  request<GroupMembersResponse>(`/projects/${encodeURIComponent(slug)}/members`);

// `id` is the GroupMemberDto.id (the membership row), not the accountId.
export const updateGroupMember = (
  id: string,
  body: UpdateGroupMemberRequest,
): Promise<GroupMembersResponse> =>
  request<GroupMembersResponse>(`/members/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

export const revokeGroupMember = (id: string): Promise<GroupMembersResponse> =>
  request<GroupMembersResponse>(`/members/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const updateRevenueSplit = (
  slug: string,
  body: UpdateRevenueSplitRequest,
): Promise<GroupMembersResponse> =>
  request<GroupMembersResponse>(`/projects/${encodeURIComponent(slug)}/revenue-split`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

// CS-10: accept or refuse a pending proposal (a split, a leader's demotion or removal).
export const answerGroupProposal = (slug: string, proposalId: string, action: ProposalAnswer): Promise<GroupMembersResponse> =>
  request<GroupMembersResponse>(`/projects/${encodeURIComponent(slug)}/proposals/${encodeURIComponent(proposalId)}/consent`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  });

// CS-10: the proposer withdraws their pending proposal.
export const withdrawGroupProposal = (slug: string, proposalId: string): Promise<GroupMembersResponse> =>
  request<GroupMembersResponse>(`/projects/${encodeURIComponent(slug)}/proposals/${encodeURIComponent(proposalId)}/withdraw`, { method: 'POST' });

// CS-10 « Historique des parts »: the append-only split versions, newest first.
export const getSplitHistory = (slug: string, before?: number): Promise<SplitHistoryResponse> =>
  request<SplitHistoryResponse>(`/projects/${encodeURIComponent(slug)}/revenue-split/history${before ? `?before=${before}` : ''}`);

// CS-10: where a consent request notification opens.
export const getGroupProposalLocation = (id: string): Promise<GroupProposalLocationResponse> =>
  request<GroupProposalLocationResponse>(`/group-proposals/${encodeURIComponent(id)}/location`);

// ─── CS-7 · chapters ("Espace projet" → Chapitres tab) ───────────────────────
import type {
  ChapterDto,
  ChapterListResponse,
  CreateChapterRequest,
  UpdateChapterPageOrderRequest,
  UpdateChapterRequest,
} from '@encre-et-plume/shared';

export const getProjectChapters = (slug: string): Promise<ChapterListResponse> =>
  request<ChapterListResponse>(`/projects/${encodeURIComponent(slug)}/chapters`);

export const createChapter = (slug: string, body: CreateChapterRequest): Promise<ChapterDto> =>
  request<ChapterDto>(`/projects/${encodeURIComponent(slug)}/chapters`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const updateChapter = (id: string, body: UpdateChapterRequest): Promise<ChapterDto> =>
  request<ChapterDto>(`/chapters/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

/** Studio 5F « Publier le chapitre » — leadership only; 409 `{ blockers }` when the server's checklist
 *  disagrees with the screen's. */
export const publishChapter = (
  id: string,
  body: import('@encre-et-plume/shared').PublishChapterRequest,
): Promise<import('@encre-et-plume/shared').PublishChapterResponse> =>
  request(`/chapters/${encodeURIComponent(id)}/publish`, { method: 'POST', body: JSON.stringify(body) });

// 204, no body. R2-6: 409 while the chapter still holds cards (move or delete them first) and 409
// on a published chapter — a chapter delete never destroys or orphans a member's cards.
/** PUB-1 « Dépublier »: a published (after its first 24 h) or scheduled chapter back to draft; leadership only. */
export const unpublishChapter = (id: string): Promise<void> =>
  request<void>(`/chapters/${encodeURIComponent(id)}/unpublish`, { method: 'POST' });

export const deleteChapter = (id: string): Promise<void> =>
  request<void>(`/chapters/${encodeURIComponent(id)}`, { method: 'DELETE' });

// ─── CS-6 · « Réorganiser les pages » ────────────────────────────────────────

/** The chapter's COMPLETE page order (first slot first). 400 if it is not a full permutation of the
 *  chapter's cards — a stale grid is refused rather than silently dropping a page. */
export const updateChapterPageOrder = (id: string, body: UpdateChapterPageOrderRequest): Promise<ChapterDto> =>
  request<ChapterDto>(`/chapters/${encodeURIComponent(id)}/page-order`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

/** Designate the chapter's cover card; `{ pageId: null }` clears back to the implicit first page. */


// ─── CS-8 · project discussion ("Espace projet" → Discussion tab) ────────────
// The project thread IS MC-9's conversation reached through `Conversation.projectId` — these two
// routes are its project-scoped façade. Member-only server-side (404 private / 403 public).
import type { ProjectChatPage, SendProjectMessageRequest } from '@encre-et-plume/shared';

/** Newest-first page of the project's thread + the conversationId to match `message:new` against. */
export const getProjectMessages = (slug: string, cursor?: string): Promise<ProjectChatPage> =>
  request<ProjectChatPage>(
    `/projects/${encodeURIComponent(slug)}/messages${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
  );

export const sendProjectMessage = (slug: string, body: SendProjectMessageRequest): Promise<MessageDto> =>
  request<MessageDto>(`/projects/${encodeURIComponent(slug)}/messages`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

/** CS-8 D-3: author-only destroy. 403 on someone else's message, 404 when unknown/not a participant.
 *  MC-15: also 403 on a SALON message — the server refuses it, the dock merely omits the item. */
export const deleteMessage = (messageId: string): Promise<void> =>
  request<void>(`/messages/${encodeURIComponent(messageId)}`, { method: 'DELETE' });

// ─── MC-15 · message actions (one set of routes, all three surfaces) ─────────
import type { EditMessageRequest, MessageLikesPage } from '@encre-et-plume/shared';

/** Author-only edit; 403 on someone else's message AND on any salon message. */
export const editMessage = (messageId: string, body: EditMessageRequest): Promise<MessageDto> =>
  request<MessageDto>(`/messages/${encodeURIComponent(messageId)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

/** Idempotent: liking twice is one row (composite PK), unliking an absent like is still a 204. */
export const likeMessage = (messageId: string): Promise<void> =>
  request<void>(`/messages/${encodeURIComponent(messageId)}/like`, { method: 'POST' });

export const unlikeMessage = (messageId: string): Promise<void> =>
  request<void>(`/messages/${encodeURIComponent(messageId)}/like`, { method: 'DELETE' });

/**
 * R2-B: WHO liked, fetched only when the reader opens the list. Deliberately not part of the message
 * DTO — every thread page would otherwise carry likers almost nobody opens. Participant-gated (404),
 * paginated, MC-10-blocked accounts already excluded server-side.
 */
export const getMessageLikes = (messageId: string, cursor?: string): Promise<MessageLikesPage> =>
  request<MessageLikesPage>(
    `/messages/${encodeURIComponent(messageId)}/likes${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
  );

// ─── Studio 6A/6B · romans — a novel chapter's stage, la main, objectif, place ─────────────────────

/** « Écriture »-gated. 409 on « Validé » while a comment against the manuscript's current version is
 *  open, and when a move would renumber a published chapter. */
export const updateManuscriptChapter = (
  id: string,
  body: import('@encre-et-plume/shared').UpdateManuscriptChapterRequest,
): Promise<import('@encre-et-plume/shared').NovelChapterState> =>
  request(`/chapters/${encodeURIComponent(id)}/manuscript`, { method: 'PATCH', body: JSON.stringify(body) });

/** « Dupliquer » — the copy (manuscript draft included) lands right after the source. */
export const duplicateChapter = (id: string): Promise<{ id: string }> =>
  request(`/chapters/${encodeURIComponent(id)}/duplicate`, { method: 'POST' });

// ─── MR-1 · support tiers « Paliers & récompenses » + subscriptions ─────────────────────────────
import type {
  CreateSubscriptionRequest,
  CreateSubscriptionResponse,
  CreateFundingGoalRequest,
  CreateSupportTierRequest,
  FundingGoalsResponse,
  UpdateFundingGoalRequest,
  SupportScope,
  SupportTiersResponse,
  UpdateSupportTierRequest,
} from '@encre-et-plume/shared';

/** Public; signed in, it also says whether you own the scope and your own subscription on it. */
export const getSupportTiers = (scope: SupportScope, id: string): Promise<SupportTiersResponse> =>
  request(`/support/tiers?scope=${scope}&id=${encodeURIComponent(id)}`);

/** Owner only. Every tier write answers the refreshed list. */
export const createSupportTier = (body: CreateSupportTierRequest): Promise<SupportTiersResponse> =>
  request('/support/tiers', { method: 'POST', body: JSON.stringify(body) });

export const updateSupportTier = (id: string, body: UpdateSupportTierRequest): Promise<SupportTiersResponse> =>
  request(`/support/tiers/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });

export const deleteSupportTier = (id: string): Promise<SupportTiersResponse> =>
  request(`/support/tiers/${encodeURIComponent(id)}`, { method: 'DELETE' });

/** MR-2 funding goals. Public read; owner writes, each answering the refreshed list. */
export const getFundingGoals = (scope: SupportScope, id: string): Promise<FundingGoalsResponse> =>
  request(`/support/goals?scope=${scope}&id=${encodeURIComponent(id)}`);

export const createFundingGoal = (body: CreateFundingGoalRequest): Promise<FundingGoalsResponse> =>
  request('/support/goals', { method: 'POST', body: JSON.stringify(body) });

export const updateFundingGoal = (id: string, body: UpdateFundingGoalRequest): Promise<FundingGoalsResponse> =>
  request(`/support/goals/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });

export const deleteFundingGoal = (id: string): Promise<FundingGoalsResponse> =>
  request(`/support/goals/${encodeURIComponent(id)}`, { method: 'DELETE' });

/** Starts a monthly subscription; the caller then goes to `checkoutUrl` (the provider's payment page). */
export const createSubscription = (body: CreateSubscriptionRequest): Promise<CreateSubscriptionResponse> =>
  request('/subscriptions', { method: 'POST', body: JSON.stringify(body) });

/** The « paiement simulé » confirm of one checkout session — only exists while no payment provider key is configured. */
export const paySimulated = (session: string): Promise<void> =>
  request(`/payments/simulated/${encodeURIComponent(session)}/pay`, { method: 'POST' });

// ─── MR-3 · donations « Soutien libre » + the creator's « Dons » tab ───────────────────────────
import type { CreateDonationRequest, CreateDonationResponse, DonationItem, DonationsResponse } from '@encre-et-plume/shared';

/** A one-off donation; the caller then goes to `checkoutUrl` (the provider's payment page). */
export const createDonation = (body: CreateDonationRequest): Promise<CreateDonationResponse> =>
  request('/donations', { method: 'POST', body: JSON.stringify(body) });

/** The signed-in owner's paid donations (every scope they own) + this month's figures; `cursor` pages on. */
export const getDonations = (cursor?: string): Promise<DonationsResponse> =>
  request(`/donations${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);

// ─── MR-5 « Revenus » › « Aperçu » (the signed-in account's own figures) ────────────
import type { RevenueActivityResponse, RevenueByTier, RevenueOverview, RevenueProjectsResponse, RevenueTrend } from '@encre-et-plume/shared';

export const getRevenueOverview = (): Promise<RevenueOverview> => request('/revenue/overview');

export const getRevenueProjects = (cursor?: string): Promise<RevenueProjectsResponse> =>
  request(`/revenue/projects${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);

export const getRevenueTrend = (months: number): Promise<RevenueTrend> => request(`/revenue/trend?months=${months}`);

/** « Par palier » for the project (or page) of mine that earned most over the last 30 days. */
export const getRevenueByTier = (): Promise<RevenueByTier> => request('/revenue/by-tier');

export const getRevenueActivity = (cursor?: string): Promise<RevenueActivityResponse> =>
  request(`/revenue/activity${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);

/** « Remercier »: the message goes to the donor as a direct message; once per donation. */
export const thankDonation = (id: string, message: string): Promise<DonationItem> =>
  request(`/donations/${encodeURIComponent(id)}/thank`, { method: 'POST', body: JSON.stringify({ message }) });

// ─── MR-6 · « Revenus » › « Versements » ────────────────────────────────────────────────────────
import type { PayoutBalance, PayoutMethodResponse, PayoutRow, PayoutsResponse, PayoutVerificationResponse } from '@encre-et-plume/shared';

/** My unpaid share (« Solde disponible »), what a withdrawal pays now, and why it may not. */
export const getPayoutBalance = (): Promise<PayoutBalance> => request('/payouts/balance');

/** My payouts, newest first; `cursor` pages on. */
export const getPayouts = (cursor?: string): Promise<PayoutsResponse> => request(`/payouts${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);

/** « Retirer maintenant »: the whole balance, as confirmed (`amountCents`: the gross shown). */
export const withdrawPayout = (amountCents: number): Promise<PayoutRow> =>
  request('/payouts/withdraw', { method: 'POST', body: JSON.stringify({ amountCents }) });

export const getPayoutMethod = (): Promise<PayoutMethodResponse> => request('/payouts/method');

/** « Terminer la vérification »: the provider's identity check page (made on this request only). */
export const startPayoutVerification = (): Promise<PayoutVerificationResponse> => request('/payouts/method/verification', { method: 'POST' });

/** The IBAN goes to the provider; only its last 4 digits come back. */
export const savePayoutMethod = (iban: string): Promise<PayoutMethodResponse> =>
  request('/payouts/method', { method: 'PATCH', body: JSON.stringify({ iban }) });

// ─── MR-4 · subscriptions management: « Mes abonnements » + the owner's roster ──────────────────
import type {
  ChangeSubscriptionTierRequest,
  ChangeSubscriptionTierResponse,
  MySubscriptionItem,
  MySubscriptionsResponse,
  SubscriberFilter,
  SubscriberMetrics,
  SubscribersResponse,
  TierChangePreview,
} from '@encre-et-plume/shared';

// ─── MR-7 « Mes paiements » ──────────────────────────────────────────────────
import type { CreateRefundRequestBody, PaymentDto, PaymentsResponse } from '@encre-et-plume/shared';

/** My payments (receipts, refund requests), newest first; `cursor` pages on. */
export const getMyPayments = (cursor?: string): Promise<PaymentsResponse> =>
  request(`/me/payments${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);

/** A refund request on one of my payments: a reason and optional details, never an amount (the staff decides). */
export const requestRefund = (id: string, body: CreateRefundRequestBody): Promise<PaymentDto> =>
  request(`/me/payments/${encodeURIComponent(id)}/refund-request`, { method: 'POST', body: JSON.stringify(body) });

/**
 * The receipt PDF (the session cookie authenticates it), saved as « recu-EP-000123.pdf ». Fetched rather than linked
 * so the page can say it is being made and when it failed.
 */
export const downloadReceipt = (id: string, receiptNumber: string): Promise<void> =>
  downloadPdf(`/me/payments/${encodeURIComponent(id)}/receipt`, `recu-${receiptNumber}.pdf`);

/** The credit note (« avoir ») of a refund settled on one of my payments, saved as « avoir-AV-000012.pdf ». */
export const downloadCreditNote = (id: string, refundId: string, number: string): Promise<void> =>
  downloadPdf(`/me/payments/${encodeURIComponent(id)}/credit-notes/${encodeURIComponent(refundId)}`, `avoir-${number}.pdf`);

async function downloadPdf(path: string, fileName: string): Promise<void> {
  const res = await fetch(`${BASE}${path}`, { credentials: 'include' });
  if (!res.ok) {
    throw (await res.json().catch(() => ({ statusCode: res.status, message: 'Erreur réseau', error: 'NETWORK_ERROR' }))) as ApiError;
  }
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: fileName });
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** The signed-in supporter's own subscriptions (current and past), newest first; `cursor` pages on. */
export const getMySubscriptions = (cursor?: string): Promise<MySubscriptionsResponse> =>
  request(`/me/subscriptions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);

/** What a tier change does, priced, before committing (an upgrade's charge now, a downgrade's renewal date). */
export const previewTierChange = (id: string, tierId: string): Promise<TierChangePreview> =>
  request(`/subscriptions/${encodeURIComponent(id)}/tier-change?tierId=${encodeURIComponent(tierId)}`);

/**
 * Echoes the preview the supporter saw (instant, amount now, new price): a 409 when anything moved since.
 * Upgrade: charged pro rata now (or a bank confirmation first); downgrade: at the period end.
 */
export const changeSubscriptionTier = (id: string, body: ChangeSubscriptionTierRequest): Promise<ChangeSubscriptionTierResponse> =>
  request(`/subscriptions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });

/** Stops renewing; access and perks run until the end of the paid period. */
export const cancelSubscription = (id: string): Promise<MySubscriptionItem> =>
  request(`/subscriptions/${encodeURIComponent(id)}/cancel`, { method: 'POST' });

export const resumeSubscription = (id: string): Promise<MySubscriptionItem> =>
  request(`/subscriptions/${encodeURIComponent(id)}/resume`, { method: 'POST' });

/** Owner only: one scope's roster, sorted by contribution; `cursor` pages on. */
export const getSubscribers = (scope: SupportScope, id: string, filter: SubscriberFilter, cursor?: string): Promise<SubscribersResponse> =>
  request(`/subscribers?scope=${scope}&id=${encodeURIComponent(id)}&filter=${filter}&sort=contribution${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);

/** Owner only: per-tier distribution and retention. */
export const getSubscriberMetrics = (scope: SupportScope, id: string): Promise<SubscriberMetrics> =>
  request(`/subscribers/metrics?scope=${scope}&id=${encodeURIComponent(id)}`);
import type { CreateReportRequest, CreateReportResponse } from '@encre-et-plume/shared';

// ─── PUB-6 « Signaler » ───────────────────────────────────────────────────────
export const createReport = (body: CreateReportRequest): Promise<CreateReportResponse> =>
  request<CreateReportResponse>('/reports', { method: 'POST', body: JSON.stringify(body) });

// ─── PUB-3 « Avis » ────────────────────────────────────────────────────────────
import type { CreateReviewRequest, CreateReviewResponse, ReviewsResponse } from '@encre-et-plume/shared';
export const listReviews = (workId: string, cursor?: string): Promise<ReviewsResponse> =>
  request<ReviewsResponse>(`/works/${encodeURIComponent(workId)}/reviews${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
export const saveReview = (workId: string, body: CreateReviewRequest): Promise<CreateReviewResponse> =>
  request<CreateReviewResponse>(`/works/${encodeURIComponent(workId)}/reviews`, { method: 'POST', body: JSON.stringify(body) });

// PUB-4: follow a creator (idempotent both ways; the follower is the session account).
export const followCreator = (creatorId: string): Promise<void> =>
  request<void>('/follows', { method: 'POST', body: JSON.stringify({ creatorId }) });

export const unfollowCreator = (creatorId: string): Promise<void> =>
  request<void>('/follows', { method: 'DELETE', body: JSON.stringify({ creatorId }) });

export const getFollowers = (creatorId: string, opts: { cursor?: string; limit?: number } = {}): Promise<FollowersResponse> => {
  const q = new URLSearchParams();
  if (opts.cursor) q.set('cursor', opts.cursor);
  if (opts.limit) q.set('limit', String(opts.limit));
  const qs = q.toString();
  return request<FollowersResponse>(`/creators/${encodeURIComponent(creatorId)}/followers${qs ? `?${qs}` : ''}`);
};

// ─── Admin reports (AD-2) ─────────────────────────────────────────────────────
import type {
  AdminReportCounts,
  AdminReportDetail,
  ReportActionRequest,
  AdminEditorAccountCounts,
  AdminEditorAccountItem,
  AddEditorAccountRequest,
  EditorDecisionRequest,
} from '@encre-et-plume/shared';

export const getAdminReportPerson = (id: string): Promise<{ displayName: string }> =>
  request<{ displayName: string }>(`/admin/reports/person/${encodeURIComponent(id)}`);

export const getAdminReportCounts = (): Promise<AdminReportCounts> => request<AdminReportCounts>('/admin/reports/counts');

export const getAdminReport = (id: string): Promise<AdminReportDetail> =>
  request<AdminReportDetail>(`/admin/reports/${encodeURIComponent(id)}`);

export const actOnReport = (id: string, body: ReportActionRequest): Promise<AdminReportDetail> =>
  request<AdminReportDetail>(`/admin/reports/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });

// AD-3: admin editor-account verification queue (`id` = the verification request id).
export const getAdminEditorAccountCounts = (): Promise<AdminEditorAccountCounts> =>
  request<AdminEditorAccountCounts>('/admin/editor-accounts/counts');

export const decideEditorAccount = (id: string, body: EditorDecisionRequest): Promise<AdminEditorAccountItem> =>
  request<AdminEditorAccountItem>(`/admin/editor-accounts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });

/** Task 26 « Ajouter un compte »: an existing member (or unverified editor) becomes a verified publisher. */
export const addEditorAccount = (body: AddEditorAccountRequest): Promise<AdminEditorAccountItem> =>
  request<AdminEditorAccountItem>('/admin/editor-accounts', { method: 'POST', body: JSON.stringify(body) });

// AD-4: revoke / restore a work or an illustration (staff; RolesGuard on the API) and the « Contenus » console.
import type { ContentStatusRequest, ContentStatusResponse, ContentType } from '@encre-et-plume/shared';

export const setContentStatus = (type: ContentType, id: string, body: ContentStatusRequest): Promise<ContentStatusResponse> =>
  request<ContentStatusResponse>(`/admin/content/${type}/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: JSON.stringify(body) });

// PUB-5: public share url + OpenGraph metadata (no auth needed).
export const getShare = (targetType: ShareTargetType, id: string): Promise<ShareMeta> =>
  request<ShareMeta>(`/share/${targetType}/${encodeURIComponent(id)}`);

// PUB-8: public news feed + article (no auth).
export const getNews = (opts: { category?: NewsCategory; cursor?: string } = {}): Promise<NewsFeedResponse> => {
  const q = new URLSearchParams();
  if (opts.category) q.set('category', NEWS_CATEGORY_QUERY[opts.category]);
  if (opts.cursor) q.set('cursor', opts.cursor);
  const qs = q.toString();
  return request<NewsFeedResponse>(`/news${qs ? `?${qs}` : ''}`);
};

export const getNewsArticle = (id: string): Promise<NewsArticle> => request<NewsArticle>(`/news/${encodeURIComponent(id)}`);

// PUB-7: contests. Reads are public; entering, voting and feedback use the session account.
export const getContests = (opts: { status?: ContestStatus; cursor?: string } = {}): Promise<ContestListResponse> => {
  const q = new URLSearchParams();
  if (opts.status) q.set('status', opts.status);
  if (opts.cursor) q.set('cursor', opts.cursor);
  const qs = q.toString();
  return request<ContestListResponse>(`/contests${qs ? `?${qs}` : ''}`);
};

export const getContest = (id: string): Promise<ContestDetail> => request<ContestDetail>(`/contests/${encodeURIComponent(id)}`);

export const getContestEntries = (id: string, opts: { cursor?: string } = {}): Promise<ContestEntriesResponse> =>
  request<ContestEntriesResponse>(`/contests/${encodeURIComponent(id)}/entries${opts.cursor ? `?cursor=${encodeURIComponent(opts.cursor)}` : ''}`);

export const getContestSubmissionOptions = (): Promise<ContestSubmissionOptions> =>
  request<ContestSubmissionOptions>('/contests/submission-options');

export const enterContest = (id: string, body: EnterContestRequest): Promise<ContestEntryCreated> =>
  request<ContestEntryCreated>(`/contests/${encodeURIComponent(id)}/entries`, { method: 'POST', body: JSON.stringify(body) });

export const voteContestEntry = (id: string, entryId: string): Promise<void> =>
  request<void>(`/contests/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}/vote`, { method: 'POST' });

export const unvoteContestEntry = (id: string, entryId: string): Promise<void> =>
  request<void>(`/contests/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}/vote`, { method: 'DELETE' });

/** AD-9 (owner 2026-12-15): withdraw an entry the caller may withdraw (`ContestEntryItem.canWithdraw`). */
export const withdrawContestEntry = (id: string, entryId: string): Promise<void> =>
  request<void>(`/contests/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}`, { method: 'DELETE' });

export const getContestEntryFeedback = (id: string, entryId: string): Promise<ContestEntryFeedback> =>
  request<ContestEntryFeedback>(`/contests/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}/feedback`);

// ─── PUB-2 comments ───────────────────────────────────────────────────────────
import type { ModerationAction, ModerationResponse } from '@encre-et-plume/shared';
import type { CommentDto, CommentHeartResponse, CommentsResponse, CommentTargetType, CreateCommentRequest } from '@encre-et-plume/shared';

export const getComments = (targetType: CommentTargetType, targetId: string, cursor?: string): Promise<CommentsResponse> => {
  const q = new URLSearchParams({ targetType, targetId });
  if (cursor) q.set('cursor', cursor);
  return request<CommentsResponse>(`/comments?${q}`);
};

export const postComment = (body: CreateCommentRequest): Promise<CommentDto> =>
  request<CommentDto>('/comments', { method: 'POST', body: JSON.stringify(body) });

// AD-5: hide, delete or restore (staff or owner of the work; the server decides).
export const moderateComment = (id: string, action: ModerationAction): Promise<ModerationResponse> =>
  request<ModerationResponse>(`/comments/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ action }) });
export const moderateReview = (id: string, action: ModerationAction): Promise<ModerationResponse> =>
  request<ModerationResponse>(`/reviews/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ action }) });

export const heartComment = (id: string, on: boolean): Promise<CommentHeartResponse> =>
  request<CommentHeartResponse>(`/comments/${id}/heart`, { method: on ? 'POST' : 'DELETE' });

// ─── PE-1 editor space access ─────────────────────────────────────────────────
import type { CreateEditorVerificationRequest, EditorAccessDto, EditorialLineDto, EditorVerificationRequestDto, TalentsResponse, TrendsResponse } from '@encre-et-plume/shared';

/** PE-2: the talent radar (verified editors only). */
export const getTalents = (query: URLSearchParams): Promise<TalentsResponse> =>
  request<TalentsResponse>(`/editeur/talents${query.toString() ? `?${query.toString()}` : ''}`);

/** Task 33: the publisher's own editorial line (the radar's « ligne éditoriale » score), and the complete new set. */
export const getEditorialLine = (): Promise<EditorialLineDto> => request<EditorialLineDto>('/editeur/editorial-line');
export const setEditorialLine = (tags: string[]): Promise<EditorialLineDto> =>
  request<EditorialLineDto>('/editeur/editorial-line', { method: 'PUT', body: JSON.stringify({ tags }) });

/** PE-5: rising genres, accelerating titles and the statistics around them (verified editors and admins). Task 36: any
 *  period, the filters and the ranked lists' rows (TrendsParams). */
export const getTrends = (p: TrendsParams): Promise<TrendsResponse> => request<TrendsResponse>(`/editeur/trends?${trendsQuery(p)}`);

/** PE-3: the editor's private shortlist (same row shape and query as the radar). */
export const getShortlist = (query: URLSearchParams): Promise<TalentsResponse> =>
  request<TalentsResponse>(`/editeur/shortlist${query.toString() ? `?${query.toString()}` : ''}`);
export const addToShortlist = (talentId: string): Promise<{ shortlisted: true }> =>
  request<{ shortlisted: true }>('/editeur/shortlist', { method: 'POST', body: JSON.stringify({ talentId }) });
export const removeFromShortlist = (talentId: string): Promise<void> =>
  request<void>(`/editeur/shortlist/${talentId}`, { method: 'DELETE' });

// ─── PE-4 contract proposals ──────────────────────────────────────────────────
import type { ContractDto, ContractStatus, ContractsResponse, CreateContractRequest, CreateContractResponse } from '@encre-et-plume/shared';

/** The editor's side (verified editors only). */
export const proposeContract = (body: CreateContractRequest): Promise<CreateContractResponse> =>
  request<CreateContractResponse>('/editeur/contracts', { method: 'POST', body: JSON.stringify(body) });
export const getEditorContracts = (page = 1): Promise<ContractsResponse> => request<ContractsResponse>(`/editeur/contracts?page=${page}`);
export const moveEditorContract = (id: string, status: ContractStatus): Promise<ContractDto> =>
  request<ContractDto>(`/editeur/contracts/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
/** The talent's side: the proposals addressed to the signed-in account. */
// CS-11: the talent's public works a proposal may bind (verified editors only).
export const getTalentWorks = (talentId: string): Promise<TalentWorksResponse> =>
  request<TalentWorksResponse>(`/editeur/talents/${encodeURIComponent(talentId)}/works`);
export const getMyContracts = (page = 1): Promise<ContractsResponse> => request<ContractsResponse>(`/me/contracts?page=${page}`);
export const moveMyContract = (id: string, status: ContractStatus): Promise<ContractDto> =>
  request<ContractDto>(`/me/contracts/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });

export const getEditorAccess = (): Promise<EditorAccessDto> => request<EditorAccessDto>('/editeur/access');

export const requestEditorVerification = (body: CreateEditorVerificationRequest): Promise<EditorVerificationRequestDto> =>
  request<EditorVerificationRequestDto>('/editeur/verification-request', { method: 'POST', body: JSON.stringify(body) });

// Task 35 « Ma maison »: the publisher's own house; a name change waits for an admin.
import type { HouseNameDecisionRequest, PublisherHouseResponse, UpdatePublisherHouseRequest } from '@encre-et-plume/shared';

export const getPublisherHouse = (): Promise<PublisherHouseResponse> => request<PublisherHouseResponse>('/editeur/house');
export const updatePublisherHouse = (body: UpdatePublisherHouseRequest): Promise<PublisherHouseResponse> =>
  request<PublisherHouseResponse>('/editeur/house', { method: 'PUT', body: JSON.stringify(body) });
export const requestHouseNameChange = (name: string): Promise<PublisherHouseResponse> =>
  request<PublisherHouseResponse>('/editeur/house/name-change', { method: 'POST', body: JSON.stringify({ name }) });
export const cancelHouseNameChange = (): Promise<PublisherHouseResponse> =>
  request<PublisherHouseResponse>('/editeur/house/name-change', { method: 'DELETE' });
/** The admin's « Valider » / « Refuser » on a waiting house name (`name` = the requested name shown; a changed one is a 409). */
export const decideHouseName = (accountId: string, body: HouseNameDecisionRequest): Promise<PublisherHouseResponse> =>
  request<PublisherHouseResponse>(`/admin/editor-accounts/${encodeURIComponent(accountId)}/house-name/decision`, { method: 'POST', body: JSON.stringify(body) });

// ─── Release calendar (DR-15) ─────────────────────────────────────────────────
import type { ReleaseFollowState, ReleasesResponse } from '@encre-et-plume/shared';

export const getReleases = (q: { from: string; to: string; scope: 'all' | 'mine'; genre: string[]; format: string[] }): Promise<ReleasesResponse> => {
  const p = new URLSearchParams({ from: q.from, to: q.to, scope: q.scope });
  if (q.genre.length) p.set('genre', q.genre.join(','));
  if (q.format.length) p.set('format', q.format.join(','));
  return request<ReleasesResponse>(`/releases?${p}`);
};

export const getReleaseFollow = (slug: string): Promise<ReleaseFollowState> =>
  request<ReleaseFollowState>(`/works/${encodeURIComponent(slug)}/release-follow`);

export const setReleaseFollow = (slug: string, on: boolean): Promise<void> =>
  request<void>(`/works/${encodeURIComponent(slug)}/release-follow`, { method: on ? 'POST' : 'DELETE' });

// PE-6: the editor's contests (organizer side).
import type {
  CommentEntryRequest,
  ContestBrief,
  DecideEntryRequest,
  OrganizerContestDto,
  OrganizerContestsResponse,
  OrganizerEntriesResponse,
  RankingRequest,
  AdminContestDto,
  ContestRankingResponse,
  ContestReviewersResponse,
  ContestStatusAction,
  AddEntryRequest,
  ContestVotingRequest,
} from '@encre-et-plume/shared';
export const getMyContests = (cursor?: string) => request<OrganizerContestsResponse>(`/editeur/contests${cursor ? `?cursor=${cursor}` : ''}`);
export const getMyContest = (id: string) => request<OrganizerContestDto>(`/editeur/contests/${id}`);
export const createContest = (b: ContestBrief) => request<OrganizerContestDto>('/editeur/contests', { method: 'POST', body: JSON.stringify(b) });
export const updateContest = (id: string, b: ContestBrief) => request<OrganizerContestDto>(`/editeur/contests/${id}`, { method: 'PUT', body: JSON.stringify(b) });
export const publishContest = (id: string) => request<OrganizerContestDto>(`/editeur/contests/${id}/publish`, { method: 'POST' });
export const getOrganizerContestEntries = (id: string, q: { type?: string; accepted?: string; cursor?: string } = {}): Promise<OrganizerEntriesResponse> => {
  const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString();
  return request<OrganizerEntriesResponse>(`/editeur/contests/${id}/entries${p ? `?${p}` : ''}`);
};
export const decideContestEntry = (id: string, entryId: string, b: DecideEntryRequest) =>
  request<void>(`/editeur/contests/${id}/entries/${entryId}`, { method: 'PATCH', body: JSON.stringify(b) });
export const commentContestEntry = (id: string, entryId: string, b: CommentEntryRequest) =>
  request<void>(`/editeur/contests/${id}/entries/${entryId}/comments`, { method: 'POST', body: JSON.stringify(b) });
export const rankContestEntries = (id: string, b: RankingRequest) =>
  request<void>(`/editeur/contests/${id}/ranking`, { method: 'PUT', body: JSON.stringify(b) });
export const publishContestResults = (id: string) => request<void>(`/editeur/contests/${id}/results`, { method: 'POST' });

// AD-9: staff run contests (/admin/contests); everyone who judges a contest (owner, staff, appointed reviewer) uses /contests/:id/judging.
/** The pickers' « Voir plus » feed over the paged list: the cursor is the next page number. */
const asFeed = <T>(r: AdminListResponse<T>) => ({ items: r.items, nextCursor: r.page * r.size < r.total ? String(r.page + 1) : null });
export const getAdminContests = (cursor?: string) => adminList<AdminContestDto>('/admin/contests', { page: Number(cursor ?? 1), size: 100, filters: {} }).then(asFeed);
/** AD-9: the approval queue's size (the console's « Concours » badge). */
export const getAdminContestCounts = () => request<import('@encre-et-plume/shared').AdminContestCounts>('/admin/contests/counts');
export const getAdminContest = (id: string) => request<AdminContestDto>(`/admin/contests/${id}`);
export const createAdminContest = (b: ContestBrief) => request<OrganizerContestDto>('/admin/contests', { method: 'POST', body: JSON.stringify(b) });
export const updateAdminContest = (id: string, b: ContestBrief) => request<OrganizerContestDto>(`/admin/contests/${id}`, { method: 'PUT', body: JSON.stringify(b) });
/** AD-9: `reason` goes with `reject`; `submittedAt` with `approve` (the submission the staff member reviewed). */
export const setAdminContestStatus = (id: string, status: ContestStatusAction, extra: { reason?: string; submittedAt?: string } = {}) =>
  request<AdminContestDto>(`/admin/contests/${id}`, { method: 'PATCH', body: JSON.stringify({ status, ...extra }) });
export const getJudgingEntries = (id: string, q: { type?: string; accepted?: string; cursor?: string } = {}): Promise<OrganizerEntriesResponse> => {
  const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString();
  return request<OrganizerEntriesResponse>(`/contests/${id}/judging/entries${p ? `?${p}` : ''}`);
};
export const decideJudgingEntry = (id: string, entryId: string, b: DecideEntryRequest) =>
  request<void>(`/contests/${id}/judging/entries/${entryId}`, { method: 'PATCH', body: JSON.stringify(b) });
export const commentJudgingEntry = (id: string, entryId: string, b: CommentEntryRequest) =>
  request<void>(`/contests/${id}/judging/entries/${entryId}/comments`, { method: 'POST', body: JSON.stringify(b) });
export const rankJudgingEntries = (id: string, b: RankingRequest) => request<void>(`/contests/${id}/judging/ranking`, { method: 'PUT', body: JSON.stringify(b) });
export const getJudgingSubmissionOptions = (id: string, creatorId: string) => request<ContestSubmissionOptions>(`/contests/${id}/judging/submission-options?creatorId=${creatorId}`);
export const addJudgingEntry = (id: string, b: AddEntryRequest) => request<void>(`/contests/${id}/judging/entries`, { method: 'POST', body: JSON.stringify(b) });
export const setContestVoting = (id: string, b: ContestVotingRequest) => request<void>(`/contests/${id}/judging/voting`, { method: 'PATCH', body: JSON.stringify(b) });
export const getContestRanking = (id: string) => request<ContestRankingResponse>(`/contests/${id}/judging/ranking`);
export const getContestReviewers = (id: string) => request<ContestReviewersResponse>(`/contests/${id}/reviewers`);
export const addContestReviewer = (id: string, accountId: string) => request<void>(`/contests/${id}/reviewers`, { method: 'POST', body: JSON.stringify({ accountId }) });
export const removeContestReviewer = (id: string, accountId: string) => request<void>(`/contests/${id}/reviewers/${accountId}`, { method: 'DELETE' });

export const getJudgingContest = (id: string) => request<OrganizerContestDto>(`/contests/${id}/judging`);

// AD-8: article authoring (staff and verified editors).
import type { AdminArticle, AdminArticleItem, ArticlePreview, ArticleWriteRequest } from '@encre-et-plume/shared';

/** « Lier un article existant »: the caller's own articles, as a « Voir plus » feed over the paged list. */
export const getAdminArticles = (q: { mine?: 'true'; cursor?: string } = {}) =>
  adminList<AdminArticleItem>('/admin/articles', { page: Number(q.cursor ?? 1), size: 100, filters: q.mine ? { mine: ['true'] } : {} }).then(asFeed);
export const getAdminArticle = (id: string): Promise<AdminArticle> => request<AdminArticle>(`/admin/articles/${encodeURIComponent(id)}`);
export const previewArticle = (body: string): Promise<ArticlePreview> => request<ArticlePreview>('/admin/articles/preview', { method: 'POST', body: JSON.stringify({ body }) });
export const createArticle = (b: ArticleWriteRequest): Promise<AdminArticle> => request<AdminArticle>('/admin/articles', { method: 'POST', body: JSON.stringify(b) });
export const updateArticle = (id: string, b: Partial<ArticleWriteRequest>): Promise<AdminArticle> =>
  request<AdminArticle>(`/admin/articles/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(b) });
export const publishArticle = (id: string, scheduledAt?: string): Promise<AdminArticle> =>
  request<AdminArticle>(`/admin/articles/${encodeURIComponent(id)}/publish`, { method: 'POST', body: JSON.stringify(scheduledAt ? { scheduledAt } : {}) });
export const unpublishArticle = (id: string): Promise<AdminArticle> => request<AdminArticle>(`/admin/articles/${encodeURIComponent(id)}/unpublish`, { method: 'POST' });
export const rejectArticle = (id: string, reason: string): Promise<AdminArticle> =>
  request<AdminArticle>(`/admin/articles/${encodeURIComponent(id)}/reject`, { method: 'POST', body: JSON.stringify({ reason }) });
export const deleteArticle = (id: string): Promise<void> => request<void>(`/admin/articles/${encodeURIComponent(id)}`, { method: 'DELETE' });

// ─── Editorial desk (PE-7) ────────────────────────────────────────────────────
import type { RedactionOverview } from '@encre-et-plume/shared';

// Maintainer only.
export const getRedactionOverview = (): Promise<RedactionOverview> => request<RedactionOverview>('/redaction/overview');

// AD-14: support ticket triage (maintainer + admin).
import type { AdminSupportTicketDetail, UpdateSupportTicketRequest } from '@encre-et-plume/shared';

export const getAdminSupportTicket = (id: string): Promise<AdminSupportTicketDetail> => request<AdminSupportTicketDetail>(`/admin/support/tickets/${encodeURIComponent(id)}`);
export const updateAdminSupportTicket = (id: string, b: UpdateSupportTicketRequest): Promise<AdminSupportTicketDetail> =>
  request<AdminSupportTicketDetail>(`/admin/support/tickets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(b) });
export const replyToSupportTicket = (id: string, body: string): Promise<AdminSupportTicketDetail> =>
  request<AdminSupportTicketDetail>(`/admin/support/tickets/${encodeURIComponent(id)}/reply`, { method: 'POST', body: JSON.stringify({ body }) });
export const resendSupportReply = (id: string, eventId: string): Promise<AdminSupportTicketDetail> =>
  request<AdminSupportTicketDetail>(`/admin/support/tickets/${encodeURIComponent(id)}/replies/${encodeURIComponent(eventId)}/resend`, { method: 'POST' });
export const addSupportTicketNote = (id: string, body: string): Promise<AdminSupportTicketDetail> =>
  request<AdminSupportTicketDetail>(`/admin/support/tickets/${encodeURIComponent(id)}/notes`, { method: 'POST', body: JSON.stringify({ body }) });

// ─── AD-12 « Finances » (admin only; the API re-checks the role) ─────────────────────────────────────
import type {
  AdminRefundBody,
  ApproveRefundRequestBody,
  BalanceAdjustmentBody,
  DenyRefundRequestBody,
  FinanceActionResult,
  FinanceCounts,
  FinancePaymentDetail,
  FinancePayoutDetail,
  FinanceReasonBody,
  FinanceUserSummary,
  PayoutProjection,
  UpdateDisputeBody,
} from '@encre-et-plume/shared';

const post = <T>(path: string, body: unknown, method = 'POST') => request<T>(path, { method, body: JSON.stringify(body) });

export const getFinanceCounts = (): Promise<FinanceCounts> => request('/admin/finance/counts');
export const getFinancePayment = (id: string): Promise<FinancePaymentDetail> => request(`/admin/finance/payments/${encodeURIComponent(id)}`);
export const getFinancePayout = (id: string): Promise<FinancePayoutDetail> => request(`/admin/finance/payouts/${encodeURIComponent(id)}`);
export const downloadAdminReceipt = (id: string, receiptNumber: string): Promise<void> =>
  downloadPdf(`/admin/finance/payments/${encodeURIComponent(id)}/receipt`, `recu-${receiptNumber}.pdf`);
export const refundPaymentAsAdmin = (id: string, b: AdminRefundBody): Promise<FinanceActionResult> => post(`/admin/finance/payments/${encodeURIComponent(id)}/refund`, b);
export const getFinanceUserSummary = (id: string): Promise<FinanceUserSummary> => request(`/admin/finance/users/${encodeURIComponent(id)}/summary`);
export const approveRefundRequest = (id: string, b: ApproveRefundRequestBody): Promise<FinanceActionResult> =>
  post(`/admin/finance/refund-requests/${encodeURIComponent(id)}/approve`, b);
export const denyRefundRequest = (id: string, b: DenyRefundRequestBody): Promise<FinanceActionResult> =>
  post(`/admin/finance/refund-requests/${encodeURIComponent(id)}/deny`, b);
export const updateFinanceDispute = (id: string, b: UpdateDisputeBody): Promise<FinanceActionResult> => post(`/admin/finance/disputes/${encodeURIComponent(id)}`, b, 'PATCH');
export const getPayoutProjection = (): Promise<PayoutProjection> => request('/admin/finance/payout-projection');
export const freezePayouts = (creatorId: string, b: FinanceReasonBody): Promise<FinanceActionResult> =>
  post(`/admin/finance/creators/${encodeURIComponent(creatorId)}/payout-freeze`, b);
export const unfreezePayouts = (creatorId: string, b: FinanceReasonBody): Promise<FinanceActionResult> =>
  post(`/admin/finance/creators/${encodeURIComponent(creatorId)}/payout-unfreeze`, b);
export const adjustBalance = (creatorId: string, b: BalanceAdjustmentBody): Promise<FinanceActionResult> =>
  post(`/admin/finance/creators/${encodeURIComponent(creatorId)}/adjustments`, b);
export const cancelSubscriptionAsAdmin = (id: string, b: FinanceReasonBody): Promise<FinanceActionResult> =>
  post(`/admin/finance/subscriptions/${encodeURIComponent(id)}/cancel`, b);

// AD-1: the shared admin management table. Query keys: q, sort, dir, page, size, ids, plus one key
// per filter with comma-separated values; the export lives at `<path>/export` with the same query.
import type { AdminBulkResult, AdminListResponse, AdminListSize, SortDir } from '@encre-et-plume/shared';

export interface AdminListParams {
  q?: string;
  sort?: string;
  dir?: SortDir;
  page: number;
  size: AdminListSize;
  filters: Record<string, string[]>;
}

function adminListQuery(p: AdminListParams, ids?: string[]): string {
  const qs = new URLSearchParams();
  if (p.q) qs.set('q', p.q);
  if (p.sort) qs.set('sort', p.sort);
  if (p.sort && p.dir) qs.set('dir', p.dir);
  qs.set('page', String(p.page));
  qs.set('size', String(p.size));
  for (const [k, v] of Object.entries(p.filters)) if (v.length > 0) qs.set(k, v.join(','));
  if (ids && ids.length > 0) qs.set('ids', ids.join(','));
  return qs.toString();
}

export const adminList = <T>(path: string, p: AdminListParams): Promise<AdminListResponse<T>> =>
  request<AdminListResponse<T>>(`${path}?${adminListQuery(p)}`);

export const adminExportUrl = (path: string, p: AdminListParams, ids?: string[]): string =>
  `${API_ORIGIN}${path}/export?${adminListQuery(p, ids)}`;

/** `POST <path>/bulk`: the server loops over the single-item path and reports each failure. */
export const adminBulk = (path: string, body: object): Promise<AdminBulkResult> =>
  request<AdminBulkResult>(`${path}/bulk`, { method: 'POST', body: JSON.stringify(body) });

/** AD-1: the user page. */
import type { AdminUserDetail } from '@encre-et-plume/shared';

export const getAdminUserDetail = (id: string): Promise<AdminUserDetail> => request<AdminUserDetail>(`/admin/users/${encodeURIComponent(id)}`);

import type { AdminOverview } from '@encre-et-plume/shared';
export const getAdminOverview = (): Promise<AdminOverview> => request<AdminOverview>('/admin/overview');
