'use client';

// Studio 1D « Atelier » — the right panel's cards and the two floating panels the redesign draws under
// the frame (« Nouvelle correction », « Passer la main · pl. NN »). UI only: the Atelier owns the data
// and every write. Floating-layer rule: both panels hang off their trigger via useAnchoredPopover.
import { useEffect, useRef, useState } from 'react';
import { CORRECTION_REPLY_MAX, CORRECTION_STATUS_LABELS, PAGE_STAGES, type CorrectionDto, type PageStage } from '@encre-et-plume/shared';
import OnBrandSelect from '../form/OnBrandSelect';
import Parts from '../Parts';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import { relativeTime } from '../../lib/notifications';
import { CaretDownIcon, TrashIcon, WarningIcon, XIcon } from '../icons';
import { STAGE_META } from './PlanchesTab';

export interface Person {
  accountId: string;
  displayName: string;
  avatar: string | null;
}

export const firstName = (name: string) => name.split(' ')[0] ?? name;

/** Halftone-dot avatar (the redesign's member placeholder), or the photo. */
export function Avatar({ person, size = 20 }: { person: Pick<Person, 'avatar' | 'displayName'> | null; size?: number }) {
  if (person?.avatar) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={person.avatar} alt="" className="ep-atelier-avatar" style={{ width: size, height: size }} />;
  }
  return <span aria-hidden="true" className="ep-atelier-avatar" style={{ width: size, height: size }} />;
}

// ── Cards ─────────────────────────────────────────────────────────────────────

function CardHead({
  author,
  where,
  at,
  onDelete,
  deleteLabel,
  busy,
}: {
  author: Pick<Person, 'avatar' | 'displayName'>;
  where: string;
  at: string;
  onDelete?: () => void;
  deleteLabel: string;
  busy: boolean;
}) {
  return (
    <div className="ep-atelier-card-head">
      <Avatar person={author} />
      <b>{firstName(author.displayName)}</b>
      <span className="ep-atelier-card-meta">
        <Parts items={[where, relativeTime(at)]} />
      </span>
      {onDelete && (
        <button type="button" className="ep-atelier-icon-btn" onClick={onDelete} disabled={busy} aria-label={deleteLabel} title={deleteLabel}>
          <TrashIcon size={12} />
        </button>
      )}
    </div>
  );
}

export function CorrectionCard({
  c,
  caseNo,
  meId,
  author,
  assignee,
  selected,
  busy,
  error,
  onSelect,
  onResolve,
  onReopen,
  onVerify,
  onAssign,
  onDelete,
  onReply,
  onOlderReplies,
}: {
  c: CorrectionDto;
  caseNo: number | null;
  meId: string;
  author: Pick<Person, 'avatar' | 'displayName'>;
  assignee: Person | null;
  selected: boolean;
  busy: boolean;
  error: string | null;
  onSelect: () => void;
  onResolve: () => void;
  onReopen: () => void;
  onVerify: () => void;
  onAssign: (trigger: HTMLElement) => void;
  onDelete: () => void;
  /** Studio 1D « Répondre » — resolves true once the reply is saved (the field then closes). */
  onReply: (text: string) => Promise<boolean>;
  /** « Voir les réponses précédentes » — the card carries the latest replies only. */
  onOlderReplies: () => void;
}) {
  const isAuthor = c.authorId === meId;
  const replies = c.replies ?? [];
  const replyCount = Math.max(c.replyCount ?? 0, replies.length);
  // « Répondre » opens the field; with text in it, the same button (or Enter) sends.
  const [draft, setDraft] = useState<string | null>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (draft === '') fieldRef.current?.focus();
  }, [draft]);
  const send = async () => {
    if (!draft?.trim()) return;
    if (await onReply(draft.trim())) setDraft(null);
  };
  // Server rule (PATCH /corrections/:id): the author or the assignee changes status / assignee.
  const canStatus = isAuthor || c.assigneeId === meId;
  const resolved = c.status === 'corrige';
  // CS-24 — someone ELSE closed the filer's correction and the filer has not acknowledged it yet.
  const awaitingCheck = isAuthor && resolved && !!c.resolvedById && c.resolvedById !== c.authorId && !c.verifiedAt;
  const where = caseNo != null ? `Case ${caseNo}` : 'Général';

  return (
    <article
      className={`ep-atelier-card${resolved ? ' is-resolved' : ''}`}
      data-correction-id={c.id}
      data-status={c.status}
      data-selected={selected ? 'true' : undefined}
    >
      <CardHead
        author={{ ...author, displayName: c.authorName }}
        where={where}
        at={c.createdAt}
        onDelete={isAuthor ? onDelete : undefined}
        deleteLabel="Supprimer la demande"
        busy={busy}
      />
      <button type="button" className="ep-atelier-card-text" onClick={onSelect} aria-pressed={selected} aria-label={`${where} : ${c.description}`}>
        {c.description}
      </button>
      {resolved ? (
        <>
          <div className="ep-atelier-resolved">
            <Parts
              items={[
                `Résolu par ${firstName(c.resolvedByName ?? c.authorName)}`,
                c.resolvedInVersion != null && `v${c.resolvedInVersion}`,
                // CS-19 — resolved in a version a responsable has not integrated (yet): not addressed.
                c.addressed === false && c.resolvedInVersion != null && c.resolvedInVersion > c.filedAgainstVersion && 'pas encore intégrée',
                replyCount > 0 && `${replyCount} réponse${replyCount > 1 ? 's' : ''}`,
              ]}
            />
          </div>
          {(awaitingCheck || isAuthor) && (
            <div className="ep-atelier-card-actions">
              {awaitingCheck && (
                <span className="ep-atelier-await">
                  <WarningIcon size={11} /> en attente de vérification
                </span>
              )}
              {awaitingCheck && (
                <button type="button" className="ep-btn-compact ep-btn-compact--secondary ep-atelier-mini" onClick={onVerify} disabled={busy}>
                  Vu
                </button>
              )}
              {isAuthor && (
                <button type="button" className="ep-btn-compact ep-btn-compact--secondary ep-atelier-mini" onClick={onReopen} disabled={busy}>
                  Rouvrir
                </button>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="ep-atelier-tagrow">
            <span className="ep-atelier-tag">Correction</span>
            {c.status === 'en_cours' && <span className="ep-atelier-card-meta">{CORRECTION_STATUS_LABELS.en_cours}</span>}
            {canStatus ? (
              <button type="button" className="ep-atelier-assign" aria-haspopup="menu" onClick={(e) => onAssign(e.currentTarget)} disabled={busy}>
                {assignee ? (
                  <>
                    Assignée à <b>{firstName(assignee.displayName)}</b>
                  </>
                ) : (
                  'Non assignée'
                )}{' '}
                <CaretDownIcon size={8} />
              </button>
            ) : (
              <span className="ep-atelier-assign is-static">
                {assignee ? (
                  <>
                    Assignée à <b>{firstName(assignee.displayName)}</b>
                  </>
                ) : (
                  'Non assignée'
                )}
              </span>
            )}
          </div>
          {(replies.length > 0 || draft !== null) && (
            <div className="ep-atelier-thread">
              {replyCount > replies.length && (
                <button type="button" className="ep-atelier-thread-more" onClick={onOlderReplies} disabled={busy}>
                  Voir les réponses précédentes
                </button>
              )}
              {replies.length > 0 && (
                <ul aria-label="Réponses">
                  {replies.map((r) => (
                    <li key={r.id}>
                      <div className="ep-atelier-thread-head">
                        <Avatar person={{ displayName: r.authorName, avatar: r.authorAvatar }} />
                        <b>{firstName(r.authorName)}</b>
                        <span className="ep-atelier-card-meta">{relativeTime(r.createdAt)}</span>
                      </div>
                      <div className="ep-atelier-thread-text">{r.text}</div>
                    </li>
                  ))}
                </ul>
              )}
              {draft !== null && (
                <textarea
                  ref={fieldRef}
                  className="ep-atelier-thread-field"
                  aria-label="Répondre à la correction"
                  placeholder="Répondre…"
                  rows={2}
                  maxLength={CORRECTION_REPLY_MAX}
                  value={draft}
                  disabled={busy}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void send();
                    }
                    if (e.key === 'Escape') setDraft(null);
                  }}
                />
              )}
            </div>
          )}
          <div className="ep-atelier-card-actions">
            {canStatus && (
              <button type="button" className="ep-btn-compact ep-btn-compact--dark ep-atelier-mini" style={{ flex: 1 }} onClick={onResolve} disabled={busy}>
                {busy ? '…' : 'Résoudre'}
              </button>
            )}
            <button
              type="button"
              className="ep-btn-compact ep-btn-compact--secondary ep-atelier-mini"
              style={{ flex: 1 }}
              onClick={() => (draft === null ? setDraft('') : void send())}
              disabled={busy || (draft !== null && !draft.trim())}
            >
              Répondre
            </button>
          </div>
        </>
      )}
      {error && (
        <div role="alert" className="ep-atelier-card-error">
          {error}
        </div>
      )}
    </article>
  );
}

export function CommentCard({
  id,
  author,
  where,
  body,
  at,
  canDelete,
  busy,
  error,
  onDelete,
}: {
  id: string;
  author: Pick<Person, 'avatar' | 'displayName'>;
  where: string;
  body: string;
  at: string;
  canDelete: boolean;
  busy: boolean;
  error: string | null;
  onDelete: () => void;
}) {
  return (
    <article className="ep-atelier-card is-comment" data-comment-id={id}>
      <CardHead author={author} where={where} at={at} onDelete={canDelete ? onDelete : undefined} deleteLabel="Supprimer le commentaire" busy={busy} />
      <div className="ep-atelier-card-body">{body}</div>
      <div className="ep-atelier-tagrow">
        <span className="ep-atelier-tag is-comment">Commentaire</span>
      </div>
      {error && (
        <div role="alert" className="ep-atelier-card-error">
          {error}
        </div>
      )}
    </article>
  );
}

// ── « ＋ Corriger » → « Nouvelle correction » ─────────────────────────────────

export type NoteKind = 'correction' | 'commentaire';

export function CorrigerButton({
  open,
  setOpen,
  caseNo,
  hasZone,
  onWholePage,
  canCorrection,
  members,
  disabled,
  onSubmit,
}: {
  open: boolean;
  setOpen: (o: boolean) => void;
  /** The case picked in the « Cases » list; null = toute la planche. */
  caseNo: number | null;
  /** A zone has been drawn on the canvas. */
  hasZone: boolean;
  onWholePage: () => void;
  /** A correction needs the displayed drawing file to pin onto. */
  canCorrection: boolean;
  members: Person[];
  disabled: boolean;
  onSubmit: (kind: NoteKind, description: string, assigneeId: string | null) => Promise<string | null>;
}) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState<NoteKind>('correction');
  const [assigneeId, setAssigneeId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const effectiveKind: NoteKind = canCorrection ? kind : 'commentaire';
  // Not modal on purpose: « Cliquez une autre case pour changer » — clicking the Cases list or drawing
  // on the planche must not close it. Only Escape / ✕ / Annuler do.
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    open,
    (restoreFocus) => {
      if (!restoreFocus) return;
      setOpen(false);
      triggerRef.current?.focus();
    },
    { width: 300 },
  );

  const close = () => {
    setOpen(false);
    setError(null);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const description = text.trim();
    if (!description) {
      setError('Description requise');
      return;
    }
    setBusy(true);
    setError(null);
    const failure = await onSubmit(effectiveKind, description, effectiveKind === 'correction' ? assigneeId || null : null);
    setBusy(false);
    if (failure) {
      setError(failure);
      return;
    }
    setText('');
    setAssigneeId('');
    setKind('correction');
  };

  return (
    <div ref={rootRef} style={{ flex: '0 0 auto' }}>
      <button
        ref={triggerRef}
        type="button"
        className="ep-btn-danger-outline ep-atelier-corriger"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        ＋ Corriger
      </button>
      {open && (
        <div ref={panelRef} role="dialog" aria-modal="false" aria-label="Nouvelle correction" style={{ ...anchoredPanelStyle(pos, 300), zIndex: 60 }}>
          <form onSubmit={submit}>
            <div className="ep-atelier-pop-head">
              <span>Nouvelle correction</span>
              <button type="button" className="ep-atelier-icon-btn" aria-label="Fermer" onClick={close} style={{ marginLeft: 'auto' }}>
                <XIcon size={12} />
              </button>
            </div>
            <div style={{ padding: '12px 13px', display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="ep-atelier-pop-label">Sur quoi</div>
                <div className="ep-atelier-target">
                  <b>{caseNo != null ? `Case ${caseNo}` : hasZone ? 'Zone tracée' : 'Toute la planche'}</b>
                  <span>
                    {caseNo != null ? `sélectionnée sur la planche${hasZone ? ', zone tracée' : ''}` : hasZone ? 'sur la planche' : ''}
                  </span>
                </div>
                <div style={{ fontSize: 10, color: 'var(--muted2)', lineHeight: 1.45 }}>
                  Cliquez une autre case pour changer, ou choisissez «{' '}
                  <button type="button" className="ep-atelier-linkbtn" onClick={onWholePage}>
                    toute la planche
                  </button>{' '}
                  ».
                </div>
              </div>
              <textarea
                className="ep-atelier-textarea"
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Décrivez ce qui doit changer…"
                aria-label="Décrivez ce qui doit changer"
                aria-invalid={!!error}
                rows={3}
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div className="ep-atelier-pop-label">Type</div>
                <div style={{ display: 'flex', gap: 6 }} role="group" aria-label="Type">
                  <button
                    type="button"
                    className="ep-atelier-seg"
                    aria-pressed={effectiveKind === 'correction'}
                    disabled={!canCorrection}
                    title={canCorrection ? undefined : 'Aucun fichier de dessin sur cette planche'}
                    onClick={() => setKind('correction')}
                  >
                    Correction
                  </button>
                  <button type="button" className="ep-atelier-seg" aria-pressed={effectiveKind === 'commentaire'} onClick={() => setKind('commentaire')}>
                    Commentaire
                  </button>
                </div>
                <div style={{ fontSize: 10, color: 'var(--muted2)', lineHeight: 1.4 }}>Une correction bloque la validation ; un commentaire non.</div>
              </div>
              {effectiveKind === 'correction' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                  <span className="ep-atelier-pop-label">Assignée à</span>
                  <span style={{ marginLeft: 'auto' }}>
                    <OnBrandSelect aria-label="Assignée à" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} disabled={busy} style={{ minWidth: 130 }}>
                      <option value="">Non assignée</option>
                      {members.map((m) => (
                        <option key={m.accountId} value={m.accountId}>
                          {m.displayName}
                        </option>
                      ))}
                    </OnBrandSelect>
                  </span>
                </div>
              )}
              {error && (
                <div role="alert" className="ep-error" style={{ margin: 0 }}>
                  {error}
                </div>
              )}
            </div>
            <div className="ep-atelier-pop-foot">
              <button type="button" className="ep-btn-secondary" onClick={close}>
                Annuler
              </button>
              <button type="submit" className="ep-btn-primary" disabled={busy}>
                {busy ? 'Envoi…' : effectiveKind === 'correction' ? 'Ouvrir la correction' : 'Ajouter le commentaire'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

// ── « Passer la main ▾ » ──────────────────────────────────────────────────────

export interface HandoffMember extends Person {
  role: string; // « scénario », « dessin », « lettrage »
  held: number; // planches this member holds and has not finished
}

export interface HandoffChoice {
  stage: PageStage;
  holderId: string | null;
  dueDate: string | null; // 'YYYY-MM-DD'
}

const dueLabel = (iso: string | null) =>
  iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : 'Aucune';

/** The stages offered as « Prochaine étape »: back to Corrections, stay, or the next one. */
export function handoffStages(current: PageStage): PageStage[] {
  const next = PAGE_STAGES[PAGE_STAGES.indexOf(current) + 1];
  const set = new Set<PageStage>(['corrections', current, ...(next ? [next] : [])]);
  return PAGE_STAGES.filter((s) => set.has(s));
}

export function HandoffButton({
  label,
  stage,
  holderId,
  dueDate,
  openCount,
  members,
  disabled,
  onSubmit,
}: {
  /** « Pl. 07 » */
  label: string;
  stage: PageStage;
  holderId: string | null;
  dueDate: string | null;
  /** Open corrections against the current version — the CS-26 Validé gate. */
  openCount: number;
  members: HandoffMember[];
  disabled: boolean;
  onSubmit: (choice: HandoffChoice) => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<HandoffChoice>({ stage, holderId, dueDate });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    open,
    (restoreFocus) => {
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    { width: 300 },
  );

  const toggle = () => {
    if (!open) setChoice({ stage, holderId, dueDate });
    setError(null);
    setOpen(!open);
  };
  const submit = async () => {
    setBusy(true);
    setError(null);
    const failure = await onSubmit(choice);
    setBusy(false);
    if (failure) setError(failure);
    else setOpen(false);
  };
  const corrections = `${openCount} correction${openCount > 1 ? 's' : ''}`;

  return (
    <div ref={rootRef} style={{ flex: '0 0 auto', marginLeft: 'auto' }}>
      <button ref={triggerRef} type="button" className="ep-btn-dark ep-atelier-handoff" aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={toggle}>
        Passer la main <CaretDownIcon size={9} />
      </button>
      {open && (
        <div ref={panelRef} role="dialog" aria-label={`Passer la main, ${label}`} style={{ ...anchoredPanelStyle(pos, 300), zIndex: 60 }}>
          <div className="ep-atelier-pop-head">
            <Parts items={['Passer la main', label]} />
          </div>
          <div style={{ padding: '6px 0', fontSize: 13 }}>
            <div className="ep-atelier-pop-section">Prochaine étape</div>
            <div role="radiogroup" aria-label="Prochaine étape">
              {handoffStages(stage).map((s) => {
                const blocked = s === 'valide' && openCount > 0 && stage !== 'valide';
                const hint =
                  s === stage ? 'rester dessus' : blocked ? <Parts items={['bloqué', corrections]} /> : s === 'corrections' && openCount > 0 ? `${openCount} ouverte${openCount > 1 ? 's' : ''}` : '';
                return (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={choice.stage === s}
                    aria-disabled={blocked || undefined}
                    className="ep-atelier-pop-row"
                    onClick={() => !blocked && setChoice({ ...choice, stage: s })}
                  >
                    <span className="ep-atelier-dot" style={{ background: STAGE_META[s].color }} />
                    {s === 'valide' ? 'Validée' : STAGE_META[s].label}
                    {hint && <span className="ep-atelier-pop-hint">{hint}</span>}
                  </button>
                );
              })}
            </div>
            <div className="ep-atelier-pop-section is-sep">À qui</div>
            <div role="radiogroup" aria-label="À qui">
              {members.map((m, i) => (
                <button
                  key={m.accountId}
                  type="button"
                  role="radio"
                  aria-checked={choice.holderId === m.accountId}
                  className="ep-atelier-pop-row"
                  onClick={() => setChoice({ ...choice, holderId: m.accountId })}
                >
                  <Avatar person={m} />
                  <b style={{ fontSize: 12 }}>{firstName(m.displayName)}</b>
                  <span className="ep-atelier-pop-hint">
                    <Parts items={[m.role, i === 0 ? `${m.held} planche${m.held > 1 ? 's' : ''}` : m.held]} />
                  </span>
                </button>
              ))}
              <button
                type="button"
                role="radio"
                aria-checked={choice.holderId === null}
                className="ep-atelier-pop-row is-quiet"
                onClick={() => setChoice({ ...choice, holderId: null })}
              >
                Laisser sans main
                <span className="ep-atelier-pop-hint">pot commun</span>
              </button>
            </div>
            <label className="ep-atelier-pop-row is-sep ep-atelier-due">
              Échéance
              <span className="ep-atelier-pop-hint">
                {dueLabel(choice.dueDate)} <CaretDownIcon size={8} />
              </span>
              <input
                type="date"
                aria-label="Échéance"
                value={choice.dueDate ?? ''}
                onChange={(e) => setChoice({ ...choice, dueDate: e.target.value || null })}
              />
            </label>
          </div>
          {error && (
            <div role="alert" className="ep-error" style={{ margin: 0, padding: '0 13px 8px' }}>
              {error}
            </div>
          )}
          <div className="ep-atelier-pop-foot">
            <button type="button" className="ep-btn-secondary" onClick={() => setOpen(false)}>
              Annuler
            </button>
            <button type="button" className="ep-btn-primary" onClick={submit} disabled={busy}>
              {busy ? 'Envoi…' : 'Passer la main'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
