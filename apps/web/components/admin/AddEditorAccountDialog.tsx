'use client';

// Task 26 « Ajouter un compte » (Comptes éditeurs): an admin turns an existing member, or a publisher not verified yet,
// into a verified publisher account. The person must already have an account (no invitation). The picker searches the
// admin users list (name or e-mail, debounced) and lists its hits in place under the field (in the flow, never a
// floating layer). The API is the authority: its refusals (a pending request, an already verified account) stay here.
import { useEffect, useId, useRef, useState } from 'react';
import { EDITOR_DECISION_REASON_MAX, type AdminUserRow, type ApiError } from '@encre-et-plume/shared';
import { addEditorAccount, adminList } from '../../lib/api';
import { useModalDialog } from '../../lib/useModalDialog';

const fieldLabel: React.CSSProperties = { display: 'block', fontSize: 12, fontWeight: 700, margin: '12px 0 4px' };
const errText: React.CSSProperties = { color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' };
const muted: React.CSSProperties = { color: 'var(--muted2)', fontSize: 12, overflowWrap: 'anywhere' };

function isWebUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.includes('.');
  } catch {
    return false;
  }
}

/** An on-brand combobox over the admin users list: members and publishers not verified yet, by name or e-mail. */
function AccountPicker({ onPick, invalid, errorId }: { onPick: (u: AdminUserRow) => void; invalid: boolean; errorId?: string }) {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<AdminUserRow[] | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();
  const term = query.trim();

  useEffect(() => {
    setRows(null);
    setActive(0);
    if (!term) return;
    let live = true;
    const t = setTimeout(() => {
      adminList<AdminUserRow>('/admin/users', { q: term, page: 1, size: 25, filters: { role: ['utilisateur', 'editor'] } })
        .then((r) => live && setRows(r.items.filter((u) => !(u.role === 'editor' && u.publisherVerified))))
        .catch(() => live && setRows([]));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [term]);

  const hits = rows ?? [];
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && query) {
      // Clear the field without closing the dialog.
      e.preventDefault();
      e.stopPropagation();
      setQuery('');
      return;
    }
    if (!hits.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (i + 1) % hits.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i - 1 + hits.length) % hits.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      onPick(hits[active]!);
    }
  };

  return (
    <>
      <input
        id="add-editor-account"
        role="combobox"
        aria-label="Compte"
        aria-autocomplete="list"
        aria-controls={listId}
        aria-expanded={hits.length > 0}
        aria-activedescendant={hits[active] ? `${listId}-${hits[active].id}` : undefined}
        aria-invalid={invalid}
        aria-describedby={errorId}
        className="ep-input"
        placeholder="Rechercher par nom ou e-mail"
        autoComplete="off"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
        style={{ width: '100%' }}
      />
      {term && (
        <ul id={listId} role="listbox" aria-label="Compte" style={{ listStyle: 'none', margin: '6px 0 0', padding: 0, maxHeight: 220, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 4 }}>
          {rows === null && <li aria-hidden="true" style={{ ...muted, padding: '10px 12px' }}>Recherche…</li>}
          {rows !== null && hits.length === 0 && <li aria-hidden="true" style={{ ...muted, padding: '10px 12px' }}>Aucun compte trouvé</li>}
          {hits.map((u, i) => (
            <li
              key={u.id}
              id={`${listId}-${u.id}`}
              role="option"
              className="ep-option"
              data-active={i === active || undefined}
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                onPick(u);
              }}
              onMouseEnter={() => setActive(i)}
              style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', minHeight: 44, padding: '4px 12px', cursor: 'pointer' }}
            >
              <b style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{u.displayName}</b>
              <span style={muted}>{u.email}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export default function AddEditorAccountDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<AdminUserRow | null>(null);
  const [houseName, setHouseName] = useState('');
  const [website, setWebsite] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ account?: string; house?: string; website?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useModalDialog(dialogRef, onClose, busy);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const site = website.trim();
    const next = {
      ...(!picked && { account: 'Choisissez un compte.' }),
      ...(!houseName.trim() && { house: "Indiquez la maison d'édition." }),
      ...(site && !isWebUrl(site) && { website: 'Indiquez une adresse web complète, par exemple https://maison.fr.' }),
    };
    setErrors(next);
    if (!picked || Object.keys(next).length) return;
    setBusy(true);
    setFailure(null);
    try {
      await addEditorAccount({ accountId: picked.id, houseName: houseName.trim(), ...(site && { website: site }), ...(note.trim() && { note: note.trim() }) });
      onAdded();
    } catch (err) {
      const m = (err as ApiError).message;
      setFailure((Array.isArray(m) ? m.join(' ') : m) || "L'ajout a échoué, réessayez.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div aria-hidden="true" onClick={() => !busy && onClose()} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-editor-title"
        aria-busy={busy}
        style={{
          position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 61,
          width: 'min(520px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', display: 'flex', flexDirection: 'column',
          background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4,
        }}
      >
        <h3 id="add-editor-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase', padding: '16px 18px 10px', margin: 0 }}>
          Ajouter un compte éditeur
        </h3>
        <form noValidate onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ overflowY: 'auto', padding: '0 18px 12px', fontSize: 14, lineHeight: 1.5 }}>
            <p style={{ margin: 0, color: 'var(--muted)' }}>La personne doit d&apos;abord avoir un compte sur la plateforme.</p>

            <label htmlFor="add-editor-account" style={fieldLabel}>Compte</label>
            {picked ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 12px', border: '1px solid var(--line)', borderRadius: 4 }}>
                <span style={{ flex: '1 1 160px', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                  <b style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{picked.displayName}</b>
                  <span style={muted}>{picked.email}</span>
                </span>
                <button type="button" className="ep-btn-compact ep-btn-compact--secondary" disabled={busy} onClick={() => setPicked(null)} style={{ minHeight: 44 }}>
                  Changer de compte
                </button>
              </div>
            ) : (
              <AccountPicker
                invalid={Boolean(errors.account)}
                errorId={errors.account ? 'add-editor-account-err' : undefined}
                onPick={(u) => {
                  setPicked(u);
                  setErrors((x) => ({ ...x, account: undefined }));
                }}
              />
            )}
            {errors.account && <p id="add-editor-account-err" role="alert" style={errText}>{errors.account}</p>}

            <label htmlFor="add-editor-house" style={fieldLabel}>Maison d&apos;édition</label>
            <input
              id="add-editor-house"
              className="ep-input"
              maxLength={120}
              aria-required="true"
              aria-invalid={Boolean(errors.house)}
              aria-describedby={errors.house ? 'add-editor-house-err' : undefined}
              value={houseName}
              onChange={(e) => setHouseName(e.target.value)}
              style={{ width: '100%' }}
            />
            {errors.house && <p id="add-editor-house-err" role="alert" style={errText}>{errors.house}</p>}

            <label htmlFor="add-editor-site" style={fieldLabel}>Site web (facultatif)</label>
            <input
              id="add-editor-site"
              className="ep-input"
              type="url"
              inputMode="url"
              placeholder="https://"
              maxLength={300}
              aria-invalid={Boolean(errors.website)}
              aria-describedby={errors.website ? 'add-editor-site-err' : undefined}
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              style={{ width: '100%' }}
            />
            {errors.website && <p id="add-editor-site-err" role="alert" style={errText}>{errors.website}</p>}

            <label htmlFor="add-editor-note" style={fieldLabel}>Note (facultatif)</label>
            <textarea
              id="add-editor-note"
              className="ep-input"
              rows={3}
              maxLength={EDITOR_DECISION_REASON_MAX}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              style={{ width: '100%', resize: 'vertical' }}
            />
            {failure && <p role="alert" style={{ ...errText, marginTop: 12 }}>{failure}</p>}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 18px 16px', borderTop: '1px solid var(--line)' }}>
            {busy && (
              <span role="status" style={{ marginRight: 'auto', fontSize: 13, color: 'var(--muted)' }}>
                Enregistrement en cours
              </span>
            )}
            <button type="button" className="ep-btn-secondary" disabled={busy} onClick={onClose} style={{ minHeight: 44, padding: '0 16px' }}>
              Annuler
            </button>
            <button type="submit" className="ep-btn-primary" aria-disabled={busy} style={{ minHeight: 44, padding: '0 16px' }}>
              Ajouter le compte
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
