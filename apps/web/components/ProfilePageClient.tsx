'use client';

import BackButton from './BackButton';
import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useScrollLock } from '../lib/useScrollLock';
import type {
  ProfileResponse,
  ApiError,
  SeekingTargetRole,
  MediaResponse,
  MediaVariants,
  PartnerRegion,
  PartnerAvailability,
  CreatorRole,
} from '@encre-et-plume/shared';
import {
  SEEKING_TARGET_ROLES,
  SEEKING_TARGET_ROLE_LABELS,
  PARTNER_REGIONS,
  PARTNER_AVAILABILITIES,
  COUNTRY_CODES,
  CREATOR_ROLES,
  countryLabelFr,
  formatLocationFr,
} from '@encre-et-plume/shared';
import { getProfile, getProfileCollections, updateMyProfile, setAvatar, buildSrcSet, deleteAvatar } from '../lib/api';
import { apiErrorMessage } from '../lib/apiError';
import { useFetchState, useOverride } from '../lib/useFetchState';
import { useSession } from '../lib/session';
import { useBan } from './moderation/BanDialog';
import { useStaffView } from '../lib/role';
import { coverStyle } from '../lib/cover';
import ProfileTags from './ProfileTags';
import ProfileTabs, { type ProfileTab } from './ProfileTabs';
import ProfileActions, { ProposeCollabButton } from './ProfileActions';
import SupprimerCompteModal from './SupprimerCompteModal';
import { XIcon } from './icons';
import UploadControl from './UploadControl';
import GenreSuggestInput from './GenreSuggestInput';
import GenreChip from './GenreChip';
import OnBrandCheckbox from './form/OnBrandCheckbox';
import OnBrandSelect from './form/OnBrandSelect';
import './profile/profile.css';
import Parts from './Parts';
import { useReadOnly } from '../lib/viewAs';

// MC-1 §9 — creator-type labels: the craft, not a gendered job title (owner 2026-12-14).
const CREATOR_ROLE_LABELS: Record<CreatorRole, string> = {
  scenariste: 'Scénario',
  dessinateur: 'Dessin',
};

// The craft a stored seeking key names (the keys are data and never change; a legacy value shows raw).
const seekingLabel = (r: string) => SEEKING_TARGET_ROLE_LABELS[r as SeekingTargetRole] ?? r;

// MC-1 (round 2) — country picker options, sorted by French name (same order as /trouver).
const COUNTRY_OPTIONS = [...COUNTRY_CODES]
  .map((code) => ({ code, label: countryLabelFr(code) }))
  .sort((a, b) => a.label.localeCompare(b.label, 'fr'));

// The API's bio cap (UpdateProfileDto @MaxLength). The redesign's counter reads « / 600 »; the
// real limit is shown instead so the counter never contradicts the server.
const BIO_MAX = 2000;

const srOnly: React.CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0,0,0,0)' };
/** « a, b et c » */
const joinFr = (items: string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} et ${items[items.length - 1]}`;
const pill = (on: boolean) => `ep-btn-compact ep-btn-compact--${on ? 'primary' : 'secondary'}`;
const field: React.CSSProperties = { padding: '10px 12px' };
// OnBrandSelect trigger drawn like the form's inputs (P10 « Dessinatrice ▾ » field).
const selectField: React.CSSProperties = { ...field, fontSize: 13, fontWeight: 400, background: 'var(--surface2)' };

// F-2 / P8 — Public profile page client component.
// Props receive the resolved slug from the server-component wrapper.
// F-24 FE-6: `initialProfile` is the anonymous payload the server wrapper already fetched for the
// page's metadata; it seeds the first render and the client refetch below replaces it with the
// viewer-specific one (block flags, connection state).
type Props = { slug: string; initialProfile?: ProfileResponse | null };

type EditData = {
  bio: string | null;
  country: string | null;
  region: PartnerRegion | null;
  creatorRoles: CreatorRole[];
  specialty: string | null;
  availability: PartnerAvailability;
  seeking: {
    active: boolean;
    targetRole: SeekingTargetRole | null;
    genres: string[];
    projectLength: string | null;
  };
};

/**
 * Fullscreen lightbox for viewing a profile avatar at full size.
 * Opens when the user clicks the avatar image; closeable via ✕, Escape, or backdrop click.
 */
function AvatarLightbox({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose: () => void;
}) {
  useScrollLock();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
      prevFocus?.focus();
    };
  }, [onClose]);

  return (
    /* Backdrop — click to close */
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Photo de profil de ${alt}`}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 300,
        background: 'rgba(22,19,15,0.92)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        cursor: 'zoom-out',
      }}
    >
      <button
        ref={closeRef}
        type="button"
        aria-label="Fermer"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        className="ep-btn-secondary"
        style={{
          position: 'absolute',
          top: 16,
          right: 16,
          width: 44,
          height: 44,
          padding: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <XIcon size={18} />
      </button>
      {/* Full-size image — object-fit:contain, no crop/distortion */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: '100%',
          maxHeight: '90dvh',
          objectFit: 'contain',
          borderRadius: 4,
          cursor: 'default',
        }}
      />
    </div>
  );
}

export default function ProfilePageClient({ slug, initialProfile = null }: Props) {
  const session = useSession();
  const { account } = session;
  const can = useStaffView(account); // Task 24: the sanction entry point follows the viewed role
  // DR-14: the shared hook owns the load; a transient failure keeps the skeleton and retries, so
  // only a terminal 4xx reaches the "Profil introuvable" / "Erreur" view below.
  const feed = useFetchState(() => getProfile(slug), [slug], initialProfile);
  // DR-12 collections + standalone illustrations: one fetch feeds the tabs (counts, panels) and the
  // aside « Œuvres » card.
  const works = useFetchState(() => getProfileCollections(slug), [slug]);
  const fetchError = feed.error as ApiError | null;
  const loading = feed.state === 'loading';
  // Local edits (avatar upload/delete, profile save, tags) layered over the fetched profile; a
  // refetch or a slug change drops them.
  const [profileBase, setProfile] = useOverride<ProfileResponse | null>(feed.data);
  // PUB-4: the viewer's own follow action outranks any refetch, including one that started before
  // the click and lands after it (it would otherwise reset the optimistic count). Keyed by slug.
  const [followEdit, setFollowEdit] = useState<{ slug: string; viewerIsFollowing: boolean; followers: number } | null>(null);
  const profile =
    profileBase && followEdit?.slug === slug
      ? { ...profileBase, viewerIsFollowing: followEdit.viewerIsFollowing, counters: { ...profileBase.counters, followers: followEdit.followers } }
      : profileBase;
  const [tab, setTab] = useState<ProfileTab>('Œuvres publiées');

  // Edit-mode state (F-6) — P10: editing REPLACES the profile with a full-width form (not a modal).
  const [isEditing, setIsEditing] = useState(false);
  const [editData, setEditData] = useState<EditData | null>(null);
  const [saving, setSaving] = useState(false);
  // Avatar variants (F-10) — populated after a successful upload in this session
  const [avatarVariants, setAvatarVariants] = useState<MediaVariants | null>(null);
  // Whether UploadControl is currently in a busy phase (blocks save)
  const [avatarBusy, setAvatarBusy] = useState(false);
  // Fullscreen lightbox open state (avatar click)
  const [lightboxOpen, setLightboxOpen] = useState(false);
  // Delete avatar confirm/loading states
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Key to reset UploadControl internal state after avatar delete
  const [uploadKey, setUploadKey] = useState(0);
  // MC-10 (F9): block state lifted here so the "Bloqué" pill sits by the name; ProfileActions
  // owns the block/unblock actions and reports changes back via onBlockedChange.
  const [blockedOverride, setBlockedOverride] = useState<boolean | null>(null);

  const isOwner = !!account && account.slug === slug;
  const { lock } = useReadOnly(); // Task 25
  const ban = useBan('profil');

  const hasBlocked = blockedOverride ?? Boolean(feed.data?.viewerHasBlocked);

  if (loading) {
    return (
      <div role="status" aria-label="Chargement du profil…" className="ep-skeleton-delayed pp-page">
        <div aria-hidden="true" className="pp-banner" style={{ opacity: 0.35 }} />
        <div className="pp-head">
          <span aria-hidden="true" className="pp-avatar" style={{ background: 'var(--chip)' }} />
          <div className="pp-id">
            <div aria-hidden="true" style={{ height: 34, width: '40%', background: 'var(--chip)', borderRadius: 4 }} />
            <div aria-hidden="true" style={{ height: 14, width: '25%', background: 'var(--chip)', borderRadius: 4 }} />
          </div>
        </div>
      </div>
    );
  }

  if (fetchError) {
    const is404 = fetchError.statusCode === 404;
    return (
      <div style={{ maxWidth: 1000, margin: '0 auto', padding: '60px 28px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ fontSize: 'clamp(32px, 6vw, 56px)', marginBottom: 12 }}>
          {is404 ? 'Profil introuvable' : 'Erreur'}
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15 }}>
          {is404
            ? "Ce profil n'existe pas ou a été supprimé."
            : apiErrorMessage(fetchError, 'Impossible de charger ce profil.')}
        </p>
        {/* F16: this block used to offer no way to retry, unlike every sibling error block. */}
        {!is404 && (
          <button type="button" onClick={feed.retry} className="ep-btn-primary" style={{ marginTop: 16 }}>
            Réessayer
          </button>
        )}
      </div>
    );
  }

  if (!profile) return null;

  // MC-10 round 2 (F9, D8b) — the target has blocked the signed-in viewer: disclose it and render
  // no profile shell (the API already empties the portfolio; the page hides tabs/actions/stats too).
  if (profile.blockedByTarget) {
    return (
      <div style={{ maxWidth: 1000, margin: '0 auto', padding: '60px 28px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ fontSize: 'clamp(32px, 6vw, 56px)', marginBottom: 12 }}>
          Profil indisponible
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15 }}>Cette personne vous bloque.</p>
      </div>
    );
  }

  function handleStartEdit() {
    if (!profile) return;
    setEditData({
      bio: profile.bio,
      country: profile.country,
      region: profile.region,
      creatorRoles: profile.creatorRoles,
      specialty: profile.specialty,
      availability: profile.availability,
      seeking: {
        active: profile.seeking.active,
        targetRole: profile.seeking.targetRole,
        genres: profile.seeking.genres,
        projectLength: profile.seeking.projectLength,
      },
    });
    setIsEditing(true);
  }

  function handleCancel() {
    setIsEditing(false);
    setEditData(null);
  }

  function showTab(t: ProfileTab) {
    setTab(t);
    document.querySelector('[role="tablist"]')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  const setTags = (tags: string[]) => setProfile((p) => (p ? { ...p, tags } : p));

  // F-20 — seeking "Genres" chip picker: case-insensitive dedup add / remove,
  // no join/split round-trip (structural fix for the comma-separated bug).
  function addSeekingGenre(fr: string) {
    setEditData((d) => {
      if (!d) return d;
      const already = d.seeking.genres.some((g) => g.toLowerCase() === fr.toLowerCase());
      if (already) return d;
      return { ...d, seeking: { ...d.seeking, genres: [...d.seeking.genres, fr] } };
    });
  }

  function removeSeekingGenre(genre: string) {
    setEditData((d) =>
      d && { ...d, seeking: { ...d.seeking, genres: d.seeking.genres.filter((g) => g !== genre) } }
    );
  }

  async function handleAvatarUploaded(media: MediaResponse) {
    const v = media.variants as MediaVariants;
    await setAvatar(media.id);
    setAvatarVariants(v);
    setProfile((p) => (p ? { ...p, avatar: v.web } : p));
    // Refresh session so Header avatar updates too
    await session.refresh();
  }

  async function handleDeleteAvatar() {
    setDeleting(true);
    try {
      await deleteAvatar();
      setProfile((p) => (p ? { ...p, avatar: null } : p));
      setAvatarVariants(null);
      setDeleteConfirm(false);
      setUploadKey((k) => k + 1); // Reset UploadControl to idle
      await session.refresh();
    } catch {
      // ponytail: swallow; profile.avatar will re-sync on next session.refresh
    } finally {
      setDeleting(false);
    }
  }

  async function handleSave() {
    if (!editData) return;
    setSaving(true);
    try {
      // Never resubmit a targetRole the server can't accept: it's hidden when seeking is inactive,
      // and a stored legacy value (e.g. 'dessinateur' vs the current 'dessinateur·rice') would fail
      // DTO validation and 400 the WHOLE PATCH — silently dropping every field, incl. creatorRoles.
      const { targetRole } = editData.seeking;
      const safeTargetRole =
        editData.seeking.active && SEEKING_TARGET_ROLES.includes(targetRole as SeekingTargetRole)
          ? targetRole
          : null;
      const updated = await updateMyProfile({
        ...editData,
        seeking: { ...editData.seeking, targetRole: safeTargetRole },
      });
      setProfile(updated);
      setIsEditing(false);
      setEditData(null);
    } catch {
      // ponytail: simple no-op; error display can be added when UX needs it
    } finally {
      setSaving(false);
    }
  }

  // ── P10 « Modifier mon profil » — replaces the profile, full width ────────────────────
  if (isOwner && isEditing && editData) {
    const roleLabels = editData.creatorRoles.map((r) => CREATOR_ROLE_LABELS[r]);
    const previewChip =
      editData.seeking.active && editData.seeking.targetRole
        ? `Cherche une personne au ${seekingLabel(editData.seeking.targetRole).toLowerCase()}`
        : null;
    // Completeness over the fields the owner can actually fill (the banner has no upload yet).
    const checks: [boolean, string][] = [
      [!!profile.avatar, 'une photo de profil'],
      [!!editData.bio, 'une bio'],
      [!!editData.country, 'une localisation'],
      [editData.creatorRoles.length > 0, 'un rôle'],
      [!!editData.specialty, 'une spécialité'],
      [profile.tags.length > 0, 'des genres'],
    ];
    const missing = checks.filter(([ok]) => !ok).map(([, label]) => label);
    const pct = Math.round(((checks.length - missing.length) / checks.length) * 100);
    const setSeeking = (patch: Partial<EditData['seeking']>) =>
      setEditData((d) => d && { ...d, seeking: { ...d.seeking, ...patch } });

    return (
      <div className="pp-edit">
        <div className="pp-form">
          <div className="pp-form-head">
            <div>
              <p className="ep-eyebrow" style={{ margin: 0 }}>
                <Parts items={['Profil', `@${profile.slug}`]} />
              </p>
              <h1 className="pp-form-title">Modifier mon profil</h1>
            </div>
            <Link
              href={`/${profile.slug}`}
              target="_blank"
              rel="noopener"
              className="ep-btn-secondary"
              style={{ marginLeft: 'auto', fontSize: 12, padding: '9px 14px', textDecoration: 'none', whiteSpace: 'nowrap' }}
            >
              Aperçu public
            </Link>
          </div>

          <fieldset className="pp-fs">
            <legend className="pp-legend">Images</legend>
            <div className="pp-images">
              {/* Avatar — UploadControl is the « Changer » control (drop box + round preview + crop). */}
              <fieldset aria-label="Photo de profil" className="pp-fs pp-images-avatar">
                <UploadControl
                  key={uploadKey}
                  kind="avatar"
                  label="Avatar"
                  currentUrl={profile.avatar}
                  onUploaded={(media) => void handleAvatarUploaded(media)}
                  onBusyChange={setAvatarBusy}
                />
                {profile.avatar && !deleteConfirm && (
                  <button
                    type="button"
                    onClick={() => setDeleteConfirm(true)}
                    aria-label="Retirer l'avatar"
                    className="ep-btn-danger-outline"
                    style={{ fontSize: 11, padding: '7px 11px' }}
                  >
                    Retirer
                  </button>
                )}
                {/* Inline confirm step for the removal */}
                {deleteConfirm && (
                  <div
                    style={{
                      padding: '10px 12px',
                      border: '1px solid var(--red)',
                      borderRadius: 4,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span style={{ fontSize: 12, flex: 1 }}>Retirer l&apos;avatar ?</span>
                    <div style={{ display: 'flex', gap: 7 }}>
                      <button
                        type="button"
                        onClick={() => setDeleteConfirm(false)}
                        disabled={deleting}
                        className="ep-btn-secondary"
                        style={{ fontSize: 12, padding: '6px 12px' }}
                      >
                        Non
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteAvatar()}
                        disabled={deleting}
                        className="ep-btn-danger"
                        style={{ fontSize: 12, padding: '6px 12px' }}
                      >
                        {deleting ? 'Retrait…' : 'Oui, retirer'}
                      </button>
                    </div>
                  </div>
                )}
              </fieldset>
              {/* Bannière — preview only: the API has no banner upload yet (no « Changer la bannière »). */}
              <div className="pp-images-banner">
                <span className="ep-label">Bannière</span>
                <div
                  aria-hidden="true"
                  className="pp-banner pp-banner--preview"
                  style={profile.coverImage ? coverStyle(profile.userId, profile.coverImage) : undefined}
                />
              </div>
            </div>
          </fieldset>

          <fieldset className="pp-fs">
            <legend className="pp-legend">Informations</legend>
            <div className="pp-fs-body">
              <div className="pp-grid2">
                {/* Nom affiché / identifiant come from the account — not editable from the profile API. */}
                <div>
                  <label className="ep-label" htmlFor="edit-display-name">
                    Nom affiché
                  </label>
                  <input id="edit-display-name" className="ep-input" value={profile.displayName} readOnly style={field} />
                </div>
                <div>
                  <label className="ep-label" htmlFor="edit-handle">
                    Identifiant
                  </label>
                  <input
                    id="edit-handle"
                    className="ep-input"
                    value={`@${profile.slug}`}
                    readOnly
                    style={{ ...field, color: 'var(--muted2)' }}
                  />
                  <p className="pp-hint">Non modifiable : c&apos;est l&apos;adresse publique du profil.</p>
                </div>
                {/* MC-1 §9 — self-declared creator type(s): both selectable, empty allowed, so the
                    redesign's single « Rôle ▾ » select is two toggle pills. */}
                <fieldset className="pp-fs">
                  <legend className="ep-label" style={{ padding: 0 }}>
                    Rôle
                  </legend>
                  <div className="pp-pills">
                    {CREATOR_ROLES.map((r) => {
                      const on = editData.creatorRoles.includes(r);
                      return (
                        <button
                          key={r}
                          type="button"
                          aria-pressed={on}
                          onClick={() =>
                            setEditData(
                              (d) =>
                                d && {
                                  ...d,
                                  creatorRoles: d.creatorRoles.includes(r)
                                    ? d.creatorRoles.filter((x) => x !== r)
                                    : [...d.creatorRoles, r],
                                },
                            )
                          }
                          className={pill(on)}
                        >
                          {CREATOR_ROLE_LABELS[r]}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
                <div>
                  {/* MC-1 location model: a country, plus a région in France (server enforces too, B9). */}
                  <span className="ep-label">Localisation</span>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                      <OnBrandSelect
                        id="edit-country"
                        aria-label="Pays"
                        searchable
                        searchPlaceholder="Rechercher un pays"
                        style={selectField}
                        value={editData.country ?? ''}
                        onChange={(e) => {
                          const country = e.target.value || null;
                          setEditData((d) => d && { ...d, country, region: country === 'FR' ? d.region : null });
                        }}
                      >
                        <option value="">Aucun</option>
                        {COUNTRY_OPTIONS.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.label}
                          </option>
                        ))}
                      </OnBrandSelect>
                    </div>
                    {editData.country === 'FR' && (
                      <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                        <OnBrandSelect
                          id="edit-region"
                          aria-label="Région"
                          searchable
                          searchPlaceholder="Rechercher une région"
                          style={selectField}
                          value={editData.region ?? ''}
                          onChange={(e) =>
                            setEditData((d) => d && { ...d, region: (e.target.value as PartnerRegion) || null })
                          }
                        >
                          <option value="">Aucune</option>
                          {PARTNER_REGIONS.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </OnBrandSelect>
                      </div>
                    )}
                  </div>
                </div>
                {/* Spécialité feeds the profile's craft chip (roleLine) — not drawn, kept. */}
                <div>
                  <label className="ep-label" htmlFor="edit-specialty">
                    Spécialité
                  </label>
                  <input
                    id="edit-specialty"
                    className="ep-input"
                    style={field}
                    value={editData.specialty ?? ''}
                    onChange={(e) => setEditData((d) => d && { ...d, specialty: e.target.value || null })}
                    placeholder="Ex. encre & screentone"
                  />
                </div>
              </div>

              <div>
                <label className="ep-label" htmlFor="edit-bio">
                  Bio
                </label>
                <textarea
                  id="edit-bio"
                  className="ep-input"
                  rows={4}
                  maxLength={BIO_MAX}
                  style={{ padding: 12, lineHeight: 1.6, minHeight: 86, resize: 'vertical' }}
                  value={editData.bio ?? ''}
                  onChange={(e) => setEditData((d) => d && { ...d, bio: e.target.value || null })}
                  placeholder="Présentez-vous en quelques mots…"
                />
                <div className="pp-hints">
                  <span>
                    {(editData.bio ?? '').length} / {BIO_MAX} caractères
                  </span>
                  <span>Affichée dans l&apos;onglet À propos.</span>
                </div>
              </div>
            </div>
          </fieldset>

          <fieldset className="pp-fs">
            <legend className="pp-legend">Recherche de partenaire</legend>
            <div className="pp-fs-body">
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px 10px', flexWrap: 'wrap' }}>
                <OnBrandCheckbox
                  size={16}
                  label="Je cherche des partenaires"
                  checked={editData.seeking.active}
                  onChange={(e) => setSeeking({ active: e.target.checked })}
                  style={{ fontSize: 13 }}
                />
                <span style={{ color: 'var(--muted2)', fontSize: 12 }}>
                  Affiche le bandeau rouge sur votre fiche et vous fait apparaître dans Trouver.
                </span>
              </div>

              <div className="pp-grid2">
                {editData.seeking.active && (
                  <fieldset className="pp-fs">
                    <legend className="ep-label" style={{ padding: 0 }}>
                      Je cherche
                    </legend>
                    <div className="pp-pills">
                      {SEEKING_TARGET_ROLES.map((r) => (
                        <label key={r} className="pp-pill">
                          <input
                            type="radio"
                            name="edit-target-role"
                            value={r}
                            checked={editData.seeking.targetRole === r}
                            onChange={() => setSeeking({ targetRole: r })}
                          />
                          <span className={pill(editData.seeking.targetRole === r)}>{seekingLabel(r)}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
                {/* MC-1 directory availability — the API's three states, not the drawn delays. */}
                <fieldset className="pp-fs">
                  <legend className="ep-label" style={{ padding: 0 }}>
                    Disponibilité
                  </legend>
                  <div className="pp-pills">
                    {PARTNER_AVAILABILITIES.map((a) => (
                      <label key={a.key} className="pp-pill">
                        <input
                          type="radio"
                          name="edit-availability"
                          value={a.key}
                          checked={editData.availability === a.key}
                          onChange={() => setEditData((d) => d && { ...d, availability: a.key })}
                        />
                        <span className={pill(editData.availability === a.key)}>{a.fr}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </div>

              {editData.seeking.active && (
                <>
                  {/* F-20 — the genres of the project sought (they compose the red banner text). */}
                  <div>
                    <span className="ep-label">Genres</span>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, alignItems: 'center' }}>
                      {editData.seeking.genres.map((g) => (
                        <GenreChip key={g} label={g} onRemove={() => removeSeekingGenre(g)} />
                      ))}
                      <GenreSuggestInput
                        ariaLabel="Ajouter un genre"
                        placeholder="Genre…"
                        onCancel={() => {}}
                        onAdd={(fr) => addSeekingGenre(fr)}
                        onRemoveLast={() => {
                          const gs = editData.seeking.genres;
                          if (gs.length > 0) removeSeekingGenre(gs[gs.length - 1]);
                        }}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="ep-label" htmlFor="edit-project-length">
                      Longueur de projet
                    </label>
                    <input
                      id="edit-project-length"
                      className="ep-input"
                      style={field}
                      value={editData.seeking.projectLength ?? ''}
                      onChange={(e) => setSeeking({ projectLength: e.target.value || null })}
                      placeholder="Ex. projet long"
                    />
                  </div>
                </>
              )}

              {/* The profile tags (F-3) — Trouver's genre facet matches on them. Saved on each change. */}
              <div>
                <span className="ep-label">Genres &amp; affinités</span>
                <ProfileTags tags={profile.tags} isOwner onChange={setTags} />
                <p className="pp-hint">Les genres servent au calcul d&apos;affinité affiché dans Trouver.</p>
              </div>
            </div>
          </fieldset>

          {/* Actions — anchored at the end of the form */}
          <div className="pp-form-foot">
            <SupprimerCompteModal />
            <div className="pp-foot-actions">
              <button type="button" onClick={handleCancel} className="ep-btn-secondary" style={{ fontSize: 12, padding: '10px 15px' }}>
                Annuler
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || avatarBusy}
                aria-busy={avatarBusy}
                className="ep-btn-primary"
                style={{ fontSize: 12, padding: '11px 18px' }}
              >
                {saving ? 'Enregistrement…' : avatarBusy ? 'Optimisation en cours…' : 'Enregistrer'}
              </button>
            </div>
          </div>
        </div>

        <aside className="pp-edit-aside">
          <div className="pp-card pp-card--dark">
            <h2 className="pp-card-title">Ce que voient les autres</h2>
            <div className="pp-preview-id">
              {profile.avatar ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img src={profile.avatar} alt="" width={44} height={44} style={{ borderRadius: '50%', objectFit: 'cover', flex: '0 0 auto' }} />
              ) : (
                <span aria-hidden="true" className="pp-halftone" style={{ width: 44, height: 44, borderRadius: '50%', flex: '0 0 auto' }} />
              )}
              <span style={{ minWidth: 0 }}>
                <b>{profile.displayName}</b>
                <small>
                  <Parts items={[`@${profile.slug}`, ...roleLabels]} />
                </small>
              </span>
            </div>
            {previewChip && (
              <span className="pp-chip pp-chip--red" style={{ alignSelf: 'flex-start', padding: '4px 9px' }}>
                {previewChip}
              </span>
            )}
          </div>
          <div className="pp-card">
            <h2 className="pp-card-title">Complétude</h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9, fontSize: 12, color: 'var(--muted)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Profil</span>
                <b style={{ color: 'var(--ink)' }}>{pct} %</b>
              </div>
              <div
                className="pp-progress"
                role="progressbar"
                aria-label="Complétude du profil"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div style={{ width: `${pct}%` }} />
              </div>
              <span>{missing.length > 0 ? `Il manque : ${joinFr(missing)}.` : 'Profil complet.'}</span>
            </div>
          </div>
          <div className="pp-card">
            <h2 className="pp-card-title">Ailleurs</h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: 'var(--muted)' }}>
              <span>
                Le mot de passe, l&apos;e-mail et la double authentification sont dans{' '}
                <b style={{ color: 'var(--ink)' }}>Paramètres</b>.
              </span>
              <Link
                href="/parametres"
                className="ep-btn-compact ep-btn-compact--secondary"
                style={{ fontSize: 11, padding: '8px 11px', textAlign: 'center', textDecoration: 'none' }}
              >
                Ouvrir les paramètres
              </Link>
            </div>
          </div>
        </aside>
      </div>
    );
  }

  // ── P8 « Profil » ──────────────────────────────────────────────────────────────────────
  const location = formatLocationFr(profile.country, profile.region);
  const seekingChip =
    profile.seeking.active && profile.seeking.targetRole
      ? `Cherche une personne au ${seekingLabel(profile.seeking.targetRole).toLowerCase()}`
      : null;
  // MC-10 (F9): "Bloqué" pill by the name (only for a signed-in visitor who has blocked this profile).
  const showBlocked = !!account && account.id !== profile.userId && hasBlocked;
  const collections = works.data?.collections ?? [];

  return (
    <section className="pp-page">
      <div className="pp-back">
        <BackButton fallbackHref="/" fallbackLabel="Retour à l’accueil" />
      </div>
      <div
        aria-hidden="true"
        className="pp-banner"
        style={profile.coverImage ? coverStyle(profile.userId, profile.coverImage) : undefined}
      />

      <div className="pp-head">
        {/* Avatar — click to view fullscreen (only when a real image exists) */}
        {profile.avatar ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={profile.avatar}
              srcSet={avatarVariants ? buildSrcSet(avatarVariants) : undefined}
              sizes="104px"
              alt={profile.displayName}
              width={104}
              height={104}
              role="button"
              tabIndex={0}
              aria-label={`Voir la photo de profil de ${profile.displayName} en grand`}
              onClick={() => setLightboxOpen(true)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') setLightboxOpen(true);
              }}
              className="pp-avatar"
              style={{ objectFit: 'cover', cursor: 'zoom-in' }}
            />
            {lightboxOpen && (
              <AvatarLightbox src={profile.avatar} alt={profile.displayName} onClose={() => setLightboxOpen(false)} />
            )}
          </>
        ) : (
          <span aria-hidden="true" className="pp-avatar pp-halftone" />
        )}

        <div className="pp-id">
          <h1 className="pp-name">{profile.displayName}</h1>
          {/* F-1 : le « @ » choisi à l'inscription EST le slug de profil (@yuki-moreau →
              /yuki-moreau). Il est montré ici — c'est ce qui permet de l'apprendre, donc de s'en
              servir pour retrouver quelqu'un (la recherche l'interroge depuis le 2026-08-02), et de
              distinguer deux personnes qui portent le même nom d'affichage. Non modifiable : c'est
              une URL publique. Suivi des types de création (MC-1 §9). */}
          <p className="pp-handle">
            <Parts
              lead
              items={[
                <span key="handle" data-profile-handle>
                  <span aria-hidden="true">@</span>
                  <span style={srOnly}>Nom d’utilisateur : </span>
                  {profile.slug}
                </span>,
                ...profile.creatorRoles.map((r) => CREATOR_ROLE_LABELS[r]),
              ]}
            />
          </p>
          {location && (
            <p className="pp-meta">
              <span>{location}</span>
            </p>
          )}
          {(showBlocked || seekingChip || profile.tags.length > 0 || profile.specialty) && (
            <div className="pp-chips">
              {showBlocked && <span className="pp-chip pp-chip--blocked">Bloqué</span>}
              {seekingChip && <span className="pp-chip pp-chip--red">{seekingChip}</span>}
              {profile.tags.map((t) => (
                <span key={t} className="pp-chip">
                  {t}
                </span>
              ))}
              {profile.specialty && <span className="pp-chip">{profile.specialty}</span>}
            </div>
          )}
        </div>

        {/* Owner: « Modifier » (P10 replaces the page with the form) / Visitor: action row + ⋯ */}
        <div className="pp-actions">
          {isOwner ? (
            <>
              <button
                type="button"
                onClick={handleStartEdit}
                aria-label="Modifier le profil"
                {...lock}
                className="ep-btn-secondary"
                style={{ fontSize: 12, padding: '10px 14px' }}
              >
                Modifier
              </button>
              {/* MR-1: the owner's own support tiers (« Paliers & récompenses » editor). */}
              <Link href={`/soutenir/profil/${slug}`} className="ep-btn-secondary" style={{ fontSize: 12, padding: '10px 14px', textDecoration: 'none' }}>
                Mes paliers
              </Link>
            </>
          ) : (
            <ProfileActions
              profile={profile}
              account={account}
              hasBlocked={hasBlocked}
              onBlockedChange={setBlockedOverride}
              onShowTab={showTab}
              onFollowChange={(viewerIsFollowing, followers) => setFollowEdit({ slug, viewerIsFollowing, followers })}
            />
          )}
          {/* AD-6: the admin entry point (the API re-checks the role). */}
          {!isOwner && can('admin') && (
            <button type="button" className="ep-btn-danger-outline" aria-label={`Sanctionner ce compte, ${profile.displayName}`} onClick={() => ban.open([{ id: profile.userId, name: profile.displayName }], profile.userId)} style={{ fontSize: 12, padding: '10px 14px' }}>
              Sanctionner ce compte
            </button>
          )}
          {ban.element}
        </div>
      </div>

      {/* Stats row — the API counts likes, not « abonnements », so the second slot is « J'aime ». */}
      <div className="pp-stats">
        {[
          { count: profile.counters.followers, label: 'abonnés' },
          { count: profile.counters.likes, label: "J'aime" },
          { count: profile.counters.works, label: 'œuvres' },
          { count: profile.counters.supporters, label: 'soutiens' },
        ].map(({ count, label }) => (
          <span key={label}>
            <b>{count.toLocaleString('fr-FR')}</b> <span className="pp-stat-label">{label}</span>
          </span>
        ))}
      </div>

      <ProfileTabs
        slug={slug}
        bio={profile.bio}
        works={works}
        ownerName={profile.displayName}
        tab={tab}
        onTabChange={setTab}
        aside={
          <aside className="pp-aside">
            {(isOwner || profile.tags.length > 0) && (
              <div className="pp-card">
                <h2 className="pp-card-title">Genres &amp; affinités</h2>
                <ProfileTags tags={profile.tags} isOwner={isOwner} onChange={setTags} />
              </div>
            )}
            {profile.seeking.active && profile.seeking.text && (
              <div className="pp-card pp-card--dark">
                <h2 className="pp-card-title">Recherche de partenaire</h2>
                <p className="pp-card-text">{profile.seeking.text}</p>
                {!isOwner && (
                  <ProposeCollabButton
                    profile={profile}
                    account={account}
                    className="ep-btn-primary"
                    style={{ fontSize: 12, padding: 9, width: '100%' }}
                  />
                )}
              </div>
            )}
            {collections.length > 0 && (
              <div className="pp-card">
                <h2 className="pp-card-title">Œuvres</h2>
                <ul className="pp-mini-works">
                  {collections.slice(0, 5).map((c) => (
                    <li key={c.id}>
                      <Link href={`/oeuvre/${c.slug}`} className="pp-mini-work">
                        <span aria-hidden="true" className="pp-mini-thumb" style={coverStyle(c.id, c.cover)} />
                        <span style={{ minWidth: 0 }}>
                          <b>{c.title}</b>
                          <small>
                            <Parts lead items={['Collection', `${c.count} ill.`]} />
                          </small>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        }
      />
    </section>
  );
}
