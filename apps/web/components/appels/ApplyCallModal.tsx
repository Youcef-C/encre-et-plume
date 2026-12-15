'use client';

// MC-5 / MC-4X — "Candidater" application modal, replica of the redesign P5 dialog: title row,
// "<titre> · <auteur>" line, the "Je candidate en tant que :" chips (only when the call seeks >1 role
// the applicant holds — req6), Message, then "Joindre un échantillon n/3": the applicant's portfolio
// pieces as selectable thumbs, the uploaded images / PDFs as removable chips, and one file adder.
// At least 1 sample required; POST body carries `samples[]`. On 201 the parent flips the board card
// to "Candidature envoyée" via onApplied. Edit mode (MC-6) PATCHes a pending application instead.
import { useEffect, useRef, useState } from 'react';
import {
  APPLICATION_MESSAGE_MAX,
  APPLICATION_MAX_SAMPLES,
  MAX_UPLOAD_BYTES,
  type ApiError,
  type ApplicationSample,
  type ApplicationSampleRef,
  type ApplyToCallRequest,
  type CallCard,
  type CreatorRole,
  type EditApplicationRequest,
  type MediaResponse,
  type MediaVariants,
  type PortfolioItemResponse,
} from '@encre-et-plume/shared';
import { getMe, getProfile, getProfilePortfolio, applyToCall, updateMyApplication } from '../../lib/api';
import { ROLE_LABEL } from '../../lib/calls';
import { useScrollLock } from '../../lib/useScrollLock';
import { FileTextIcon, XIcon } from '../icons';
import UploadControl from '../UploadControl';
import {
  ModalHeader,
  bodyStyle,
  errText,
  focusTrap,
  footerBtn,
  footerStyle,
  overlayStyle,
  panelStyle,
  sectionLabel,
  toggleChip,
} from './modalShell';
import Parts from '../Parts';

type PortfolioState =
  | { status: 'loading' }
  | { status: 'ready'; items: PortfolioItemResponse[] }
  | { status: 'error' };

// One chosen sample (up to APPLICATION_MAX_SAMPLES, mixed sources). `id` is the portfolioItemId
// (portfolio) or the mediaId (image/document); `key` gives uploads a stable React key.
type Picked =
  | { source: 'portfolio'; id: string; thumb: string; alt: string }
  | { source: 'image'; id: string; thumb: string }
  | { source: 'document'; id: string; name: string };

function toRef(p: Picked): ApplicationSampleRef {
  return p.source === 'portfolio' ? { portfolioItemId: p.id } : { mediaId: p.id };
}

// MC-6 #7: pre-fill edit mode from the detail's samples (each now carries its ref) so existing pieces
// re-submit as refs without re-uploading. Exactly one of portfolioItemId / mediaId is set.
function sampleToPicked(s: ApplicationSample, i: number): Picked {
  if (s.portfolioItemId) return { source: 'portfolio', id: s.portfolioItemId, thumb: s.url, alt: `Échantillon ${i + 1}` };
  return s.kind === 'document'
    ? { source: 'document', id: s.mediaId as string, name: 'Document' }
    : { source: 'image', id: s.mediaId as string, thumb: s.url };
}

// Removable ✕ on an uploaded sample thumb — the redesign's 15px ink square on the corner.
const thumbRemove: React.CSSProperties = {
  position: 'absolute',
  top: -6,
  right: -6,
  width: 18,
  height: 18,
  borderRadius: 4,
  background: 'var(--ink)',
  color: 'var(--paper)',
  border: 'none',
  padding: 0,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
};

export default function ApplyCallModal({
  call,
  edit,
  onClose,
  onApplied,
}: {
  call: CallCard;
  // MC-6 amendment: when set, the modal edits a PENDING application (PATCH /me/applications/:id) instead
  // of creating one — pre-fills the message + existing samples and saves via updateMyApplication.
  // Role/appliedAs is immutable. `initialSamples` are the detail's samples (ref-carrying, MC-6 #7).
  edit?: { applicationId: string; initialMessage: string; initialSamples: ApplicationSample[] };
  onClose: () => void;
  onApplied: (callId: string, applicationId: string) => void;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = 'apply-call-title';
  const sampleErrId = 'apply-call-sample-error';
  const isEdit = edit != null;

  const [portfolio, setPortfolio] = useState<PortfolioState>({ status: 'loading' });
  const [samples, setSamples] = useState<Picked[]>(() => edit?.initialSamples.map(sampleToPicked) ?? []);
  const [message, setMessage] = useState(edit?.initialMessage ?? '');
  // req6: when the call seeks >1 role the applicant also holds, they pick which role they apply as.
  const [chooserRoles, setChooserRoles] = useState<CreatorRole[]>([]);
  const [appliedAs, setAppliedAs] = useState<CreatorRole | null>(null);

  const [uploadBusy, setUploadBusy] = useState(false);
  const [sampleError, setSampleError] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);

  // Move focus into the dialog on open.
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  // Load the applicant's portfolio pieces for the inline thumbnail picker, plus their creator roles —
  // needed only to decide whether to show the "j'applique en tant que" chooser (multi-role calls).
  useEffect(() => {
    let cancelled = false;
    getMe()
      .then((me) => Promise.all([getProfile(me.slug), getProfilePortfolio(me.slug)]))
      .then(([profile, its]) => {
        if (cancelled) return;
        const roles = profile.creatorRoles ?? [];
        const intersection = call.seekingRoles.filter((r) => roles.includes(r));
        if (intersection.length > 1) {
          setChooserRoles(intersection);
          setAppliedAs(intersection[0]);
        }
        setPortfolio({ status: 'ready', items: its });
      })
      .catch(() => !cancelled && setPortfolio({ status: 'error' }));
    return () => {
      cancelled = true;
    };
  }, [call.seekingRoles]);

  const atMax = samples.length >= APPLICATION_MAX_SAMPLES;
  const uploads = samples.filter((s) => s.source !== 'portfolio');

  function isPortfolioPicked(id: string) {
    return samples.some((s) => s.source === 'portfolio' && s.id === id);
  }

  function togglePortfolio(item: PortfolioItemResponse, alt: string) {
    setSampleError(false);
    setSamples((cur) => {
      const idx = cur.findIndex((s) => s.source === 'portfolio' && s.id === item.id);
      if (idx >= 0) return cur.filter((_, i) => i !== idx);
      if (cur.length >= APPLICATION_MAX_SAMPLES) return cur;
      return [...cur, { source: 'portfolio', id: item.id, thumb: item.image, alt }];
    });
  }

  // ONE combined box: images land as application_sample, PDF/text as application_document — routed
  // by the returned media.kind. Both count toward the same 3-sample cap.
  function onUploaded(media: MediaResponse, filename?: string) {
    setSampleError(false);
    setSamples((cur) => {
      if (cur.length >= APPLICATION_MAX_SAMPLES) return cur;
      return media.kind === 'application_document'
        ? [...cur, { source: 'document', id: media.id, name: filename ?? 'Document' }]
        : [...cur, { source: 'image', id: media.id, thumb: (media.variants as MediaVariants).thumb }];
    });
  }

  function removeUpload(mediaId: string) {
    setSamples((cur) => cur.filter((s) => !(s.source !== 'portfolio' && s.id === mediaId)));
  }

  async function handleSubmit() {
    // Mirror the submit button's enabled condition: at max samples the UploadControl unmounts and its
    // onBusyChange(false) never fires, leaving uploadBusy stuck true — so ignore uploadBusy when atMax.
    if (pending || (uploadBusy && !atMax)) return;
    if (samples.length === 0) {
      setSampleError(true);
      return;
    }
    setSampleError(false);
    setServerError(null);
    setPending(true);
    try {
      if (isEdit) {
        // MC-6 amendment: PATCH the caller's pending application — message + samples only (no appliedAs).
        const body: EditApplicationRequest = {
          samples: samples.map(toRef),
          ...(message.trim() ? { message: message.trim() } : {}),
        };
        const updated = await updateMyApplication(edit.applicationId, body);
        setSent(true);
        onApplied(updated.callId, edit.applicationId);
      } else {
        const body: ApplyToCallRequest = {
          samples: samples.map(toRef),
          ...(message.trim() ? { message: message.trim() } : {}),
          // Only sent when the chooser is shown (multi-role intersection); otherwise the server derives it.
          ...(chooserRoles.length > 1 && appliedAs ? { appliedAs } : {}),
        };
        const created = await applyToCall(call.id, body);
        setSent(true);
        onApplied(call.id, created.id);
      }
    } catch (err) {
      const apiErr = err as ApiError;
      setServerError(apiErr.message ?? 'Une erreur est survenue. Veuillez réessayer.');
    } finally {
      setPending(false);
    }
  }

  const items = portfolio.status === 'ready' ? portfolio.items : [];
  const submitDisabled = pending || (uploadBusy && !atMax);

  return (
    <div onClick={onClose} style={overlayStyle}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            onClose();
            return;
          }
          focusTrap(e, dialogRef);
        }}
        style={panelStyle(400)}
      >
        <ModalHeader id={titleId} title={isEdit ? 'Modifier ma candidature' : 'Candidater'} onClose={onClose} />

        {sent ? (
          // Success state — body replaced by confirmation.
          <div style={bodyStyle}>
            <p role="status" style={{ fontSize: 15, fontWeight: 700, margin: 0, lineHeight: 1.5 }}>
              {isEdit ? 'Candidature modifiée !' : 'Candidature envoyée !'}
            </p>
            <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0, lineHeight: 1.5 }}>
              {isEdit
                ? `Vos modifications pour ${call.title} ont été enregistrées.`
                : `${call.authorName} recevra votre candidature pour ${call.title}.`}
            </p>
          </div>
        ) : (
          <div style={bodyStyle}>
            <div style={{ fontSize: 11, color: 'var(--muted2)' }}>
              <Parts lead items={[call.title, call.authorName]} />
            </div>

            {/* req6: role chooser — only when the call seeks >1 role the applicant holds. Hidden in edit
               mode (appliedAs is immutable via PATCH /me/applications/:id). */}
            {!isEdit && chooserRoles.length > 1 && (
              <div role="group" aria-label="Je candidate en tant que :" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={sectionLabel}>Je candidate en tant que :</div>
                <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                  {chooserRoles.map((r) => (
                    <button
                      key={r}
                      type="button"
                      aria-pressed={appliedAs === r}
                      onClick={() => setAppliedAs(r)}
                      className="ap-tap"
                      style={toggleChip(appliedAs === r)}
                    >
                      {ROLE_LABEL[r]}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <label htmlFor="apply-call-message" style={sectionLabel}>
              Message
            </label>
            <textarea
              id="apply-call-message"
              className="ep-input"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={APPLICATION_MESSAGE_MAX}
              placeholder="Présentez-vous, votre style et pourquoi ce projet vous parle…"
              style={{ fontSize: 12, lineHeight: 1.45, minHeight: 70, padding: 10, resize: 'vertical' }}
            />

            {/* Joindre un échantillon — up to APPLICATION_MAX_SAMPLES mixed samples, live counter. */}
            <div
              role="group"
              aria-labelledby="apply-call-sample-label"
              aria-describedby={sampleError ? sampleErrId : undefined}
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              <div id="apply-call-sample-label" style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <span style={sectionLabel}>Joindre un échantillon</span>
                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--red-text)' }}>
                  {samples.length}/{APPLICATION_MAX_SAMPLES}
                </span>
              </div>

              {/* The applicant's portfolio pieces — tap to pick / unpick. */}
              {items.length > 0 && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  {items.map((item, i) => {
                    const selected = isPortfolioPicked(item.id);
                    const alt = item.caption ?? `Échantillon ${i + 1}`;
                    const disabled = !selected && atMax;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={selected}
                        disabled={disabled}
                        onClick={() => togglePortfolio(item, alt)}
                        style={{
                          padding: 0,
                          width: 40,
                          height: 52,
                          border: '1px solid var(--line)',
                          outline: selected ? '2px solid var(--red)' : 'none',
                          outlineOffset: 1,
                          borderRadius: 4,
                          cursor: disabled ? 'not-allowed' : 'pointer',
                          background: 'var(--thumb)',
                          overflow: 'hidden',
                          opacity: disabled ? 0.45 : 1,
                          flex: 'none',
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={item.image} alt={alt} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Uploaded (non-portfolio) samples — image thumbs with a corner ✕, PDF chips. */}
              {uploads.length > 0 && (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  {uploads.map((s) =>
                    s.source === 'image' ? (
                      <li key={s.id} style={{ position: 'relative', width: 40, height: 52, flex: 'none' }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={s.thumb}
                          alt="Échantillon téléversé"
                          width={40}
                          height={52}
                          style={{ width: 40, height: 52, objectFit: 'cover', border: '1px solid var(--line)', borderRadius: 4, display: 'block' }}
                        />
                        <button type="button" onClick={() => removeUpload(s.id)} aria-label="Retirer cet échantillon" style={thumbRemove}>
                          <XIcon size={10} />
                        </button>
                      </li>
                    ) : (
                      <li
                        key={s.id}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          border: '1px solid var(--line)',
                          borderRadius: 4,
                          padding: '7px 9px',
                          fontSize: 11,
                          fontWeight: 700,
                          maxWidth: 200,
                        }}
                      >
                        <FileTextIcon size={13} style={{ color: 'var(--muted2)', flex: 'none' }} />
                        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
                        <button
                          type="button"
                          onClick={() => removeUpload(s.id)}
                          aria-label="Retirer cet échantillon"
                          style={{ background: 'none', border: 'none', color: 'var(--muted2)', cursor: 'pointer', padding: 2, display: 'inline-flex', flex: 'none' }}
                        >
                          <XIcon size={12} />
                        </button>
                      </li>
                    ),
                  )}
                </ul>
              )}

              {/* ONE combined file adder — image, PDF or text. Remounted after each success (key on
                  the count) so a fresh idle control appears. Hidden once the cap is reached. */}
              {!atMax && (
                <UploadControl
                  key={samples.length}
                  kind="application_sample"
                  documentKind="application_document"
                  label="Ajouter un échantillon"
                  hideLabel
                  onUploaded={onUploaded}
                  onBusyChange={setUploadBusy}
                />
              )}

              <div style={{ fontSize: 11, color: 'var(--muted2)' }}>
                Maximum {APPLICATION_MAX_SAMPLES} échantillons. Images ou PDF, {MAX_UPLOAD_BYTES / (1024 * 1024)} Mo par fichier.
              </div>

              {sampleError && (
                <p id={sampleErrId} role="alert" style={{ ...errText, margin: 0 }}>
                  Ajoutez un échantillon de votre travail.
                </p>
              )}
            </div>

            {serverError && (
              <p role="alert" style={{ ...errText, margin: 0 }}>
                {serverError}
              </p>
            )}
          </div>
        )}

        <div style={footerStyle}>
          {sent ? (
            <button type="button" onClick={onClose} className="ep-btn-primary" style={footerBtn}>
              Fermer
            </button>
          ) : (
            <>
              <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
                Annuler
              </button>
              <button
                type="button"
                onClick={() => void handleSubmit()}
                // MC-5 amendment: reaching MAX must NOT block submit. At MAX the UploadControl unmounts,
                // so a lingering uploadBusy can never clear — ignore it once the cap is reached (only
                // the "add more" affordance is gated by atMax). ≥1 sample is enforced in handleSubmit.
                disabled={submitDisabled}
                className="ep-btn-primary"
                style={footerBtn}
              >
                {isEdit ? (pending ? 'Enregistrement…' : 'Enregistrer') : pending ? 'Envoi…' : 'Envoyer ma candidature'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
