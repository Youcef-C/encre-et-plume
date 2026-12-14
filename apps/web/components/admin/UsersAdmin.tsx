'use client';

// AD-1: "Utilisateurs" section of the admin console. Search + role filter + pagination; each row has a
// labelled role switcher that always asks for confirmation before persisting. The API is the authority
// (last-admin guard, admin-only); a failed change leaves the controlled switcher on the previous role.
import { useEffect, useRef, useState } from 'react';
import { ADMIN_USER_STATUSES, ADMIN_USER_STATUS_LABEL, BAN_REASON_MAX, USER_ROLES, type AdminUser, type AdminUserStatus, type UserRole } from '@encre-et-plume/shared';
import { banUser, changeUserRole, getAdminUsers, unbanUser } from '../../lib/api';
import { useSession } from '../../lib/session';
import { ROLE_LABELS } from '../../lib/role';
import { useFetchState } from '../../lib/useFetchState';
import { useModalDialog } from '../../lib/useModalDialog';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import OnBrandSelect from '../form/OnBrandSelect';
import ConfirmDialog from '../projet/ConfirmDialog';
import Spinner from '../Spinner';
import Toast from '../Toast';

const TOAST_MS = 4000;

// OnBrandSelect reads its <option> children directly, so this is called as a function, not rendered.
const roleOptions = () =>
  USER_ROLES.map((r) => (
    <option key={r} value={r}>
      {ROLE_LABELS[r]}
    </option>
  ));

export default function UsersAdmin() {
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [role, setRole] = useState<UserRole | ''>('');
  const [status, setStatus] = useState<AdminUserStatus | ''>('');
  const [banning, setBanning] = useState<AdminUser | null>(null);
  const [unbanning, setUnbanning] = useState<AdminUser | null>(null);
  const me = useSession().account?.id;
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState<{ user: AdminUser; role: UserRole } | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const { state, data, retry } = useFetchState(
    () => getAdminUsers({ role: role || undefined, status: status || undefined, search: debounced || undefined, page }),
    [role, status, debounced, page],
  );

  const say = (message: string) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };

  const confirm = async () => {
    if (!pending) return;
    setSaving(true);
    try {
      await changeUserRole(pending.user.id, pending.role);
      say(`Rôle de ${pending.user.displayName} : ${ROLE_LABELS[pending.role]}.`);
      retry();
    } catch (err) {
      say((err as { message?: string }).message ?? 'Le changement de rôle a échoué.');
    } finally {
      setSaving(false);
      setPending(null);
    }
  };

  const unban = async () => {
    if (!unbanning) return;
    setSaving(true);
    try {
      await unbanUser(unbanning.id);
      say(`${unbanning.displayName} est débanni.`);
      retry();
    } catch (err) {
      say((err as { message?: string }).message ?? 'Le débannissement a échoué.');
    } finally {
      setSaving(false);
      setUnbanning(null);
    }
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <section aria-labelledby="admin-users-title">
      <h2 id="admin-users-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Utilisateurs
      </h2>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
        <input
          type="search"
          className="ep-input"
          aria-label="Rechercher un compte"
          placeholder="Nom ou adresse e-mail"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ flex: '1 1 240px', minHeight: 44 }}
        />
        <OnBrandSelect
          aria-label="Filtrer par rôle"
          value={role}
          onChange={(e) => {
            setRole(e.target.value as UserRole | '');
            setPage(1);
          }}
          style={{ flex: '0 1 200px', minHeight: 44 }}
        >
          <option value="">Tous les rôles</option>
          {roleOptions()}
        </OnBrandSelect>
        <OnBrandSelect
          aria-label="Filtrer par statut"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as AdminUserStatus | '');
            setPage(1);
          }}
          style={{ flex: '0 1 200px', minHeight: 44 }}
        >
          <option value="">Tous les statuts</option>
          {ADMIN_USER_STATUSES.map((st) => (
            <option key={st} value={st}>
              {ADMIN_USER_STATUS_LABEL[st]}
            </option>
          ))}
        </OnBrandSelect>
      </div>

      {state === 'error' ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger les comptes.</p>
          <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
            Réessayer
          </button>
        </div>
      ) : state === 'loading' || !data ? (
        <div role="status" aria-busy="true" aria-label="Chargement des comptes" className="ep-skeleton-delayed ep-card" style={{ overflow: 'hidden' }}>
          {[1, 2, 3, 4].map((i) => (
            <div key={i} aria-hidden="true" style={{ height: 58, borderBottom: '1px solid var(--line)', background: 'var(--surface2)', opacity: 0.5 + i * 0.1 }} />
          ))}
        </div>
      ) : data.items.length === 0 ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ margin: 0, color: 'var(--muted)', fontWeight: 500 }}>Aucun compte ne correspond.</p>
        </div>
      ) : (
        <div className="ep-card" style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--ink)', textAlign: 'left' }}>
                <th scope="col" style={cell}>Compte</th>
                <th scope="col" style={cell}>Adresse e-mail</th>
                <th scope="col" style={{ ...cell, width: 200 }}>Rôle</th>
                <th scope="col" style={cell}>Statut</th>
                <th scope="col" style={cell}>Inscription</th>
                <th scope="col" style={cell}>Action</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((u) => (
                <tr key={u.id} style={{ borderBottom: '1px solid var(--line)' }}>
                  <th scope="row" style={{ ...cell, fontWeight: 700 }}>{u.displayName}</th>
                  <td style={{ ...cell, color: 'var(--muted)', overflowWrap: 'anywhere' }}>{u.email}</td>
                  <td style={cell}>
                    <OnBrandSelect
                      aria-label={`Rôle de ${u.displayName}`}
                      value={u.role}
                      onChange={(e) => {
                        const next = e.target.value as UserRole;
                        if (next !== u.role) setPending({ user: u, role: next });
                      }}
                      style={{ minHeight: 44, minWidth: 170 }}
                    >
                      {roleOptions()}
                    </OnBrandSelect>
                  </td>
                  <td style={cell}>
                    <span style={{ fontWeight: u.status === 'banned' ? 700 : 500, color: u.status === 'banned' ? 'var(--red-text)' : undefined }}>{ADMIN_USER_STATUS_LABEL[u.status]}</span>
                    {u.banReason && <div style={{ color: 'var(--muted)', fontSize: 12, overflowWrap: 'anywhere' }}>{u.banReason}</div>}
                  </td>
                  <td style={cell}>{new Date(u.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                  <td style={cell}>
                    {u.status === 'banned' ? (
                      <button type="button" className="ep-btn-secondary" aria-label={`Débannir ${u.displayName}`} onClick={() => setUnbanning(u)} style={{ minHeight: 44, padding: '0 16px' }}>
                        Débannir
                      </button>
                    ) : u.id !== me ? (
                      <button type="button" className="ep-btn-danger-outline" aria-label={`Bannir ${u.displayName}`} onClick={() => setBanning(u)} style={{ minHeight: 44, padding: '0 16px' }}>
                        Bannir
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && data.total > data.pageSize && (
        <nav aria-label="Pagination" style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 14 }}>
          <button type="button" className="ep-btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)} style={{ minHeight: 44, padding: '0 16px' }}>
            Précédent
          </button>
          <span style={{ fontSize: 13, color: 'var(--muted)' }}>
            Page {data.page} sur {totalPages}
          </span>
          <button type="button" className="ep-btn-secondary" disabled={page >= totalPages} onClick={() => setPage(page + 1)} style={{ minHeight: 44, padding: '0 16px' }}>
            Suivant
          </button>
        </nav>
      )}

      {pending && (
        <RoleConfirmDialog user={pending.user} next={pending.role} saving={saving} onCancel={() => setPending(null)} onConfirm={() => void confirm()} />
      )}

      {banning && (
        <BanDialog
          user={banning}
          onCancel={() => setBanning(null)}
          onDone={() => {
            say(`${banning.displayName} est banni.`);
            setBanning(null);
            retry();
          }}
          onError={say}
        />
      )}
      {unbanning && (
        <ConfirmDialog
          title="Débannir ce compte ?"
          message={`${unbanning.displayName} retrouve l'accès à son compte, ses contenus masqués par le bannissement sont rétablis et la personne est prévenue par e-mail.`}
          confirmLabel="Débannir"
          confirmIntent="success"
          onCancel={() => !saving && setUnbanning(null)}
          onConfirm={() => void unban()}
        />
      )}

      <Toast message={toast} />
    </section>
  );
}

// Privilege order for the confirm button intent (editor sits below the rédaction staff).
const RANK: Record<UserRole, number> = { utilisateur: 0, editor: 1, maintainer: 2, admin: 3 };

function RoleConfirmDialog({ user, next, saving, onCancel, onConfirm }: {
  user: AdminUser;
  next: UserRole;
  saving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Focus starts on Cancel (Enter must never be a one-key role change).
  useModalDialog(dialogRef, onCancel, saving, cancelRef);

  const lowering = RANK[next] < RANK[user.role];
  return (
    <>
      <div aria-hidden="true" onClick={() => !saving && onCancel()} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="role-confirm-title"
        style={{
          position: 'fixed',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          zIndex: 61,
          width: 'min(420px, calc(100vw - 32px))',
          background: 'var(--surface)',
          border: '1px solid var(--line)',
          borderRadius: 4,
          padding: 18,
        }}
      >
        <h3 id="role-confirm-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase', margin: '0 0 10px' }}>
          Changer le rôle
        </h3>
        <p style={{ fontSize: 14, lineHeight: 1.5, margin: '0 0 16px' }}>
          {user.displayName} passera de {ROLE_LABELS[user.role]} à {ROLE_LABELS[next]}. Le changement s&apos;applique dès sa prochaine requête.
        </p>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
          <button ref={cancelRef} type="button" className="ep-btn-secondary" disabled={saving} onClick={onCancel} style={{ minHeight: 44, padding: '0 16px' }}>
            Annuler
          </button>
          <button type="button" className={lowering ? 'ep-btn-danger' : 'ep-btn-primary'} disabled={saving} onClick={onConfirm} style={{ minHeight: 44, padding: '0 16px' }}>
            Confirmer
          </button>
        </div>
      </div>
    </>
  );
}

/** AD-6: reason required, the context of the entry point is shown, banning an admin needs an explicit confirmation. */
function BanDialog({ user, onCancel, onDone, onError }: { user: AdminUser; onCancel: () => void; onDone: () => void; onError: (m: string) => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [reason, setReason] = useState('');
  const [needReason, setNeedReason] = useState(false);
  const [confirmAdmin, setConfirmAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  useModalDialog(dialogRef, onCancel, busy, cancelRef);

  const isAdmin = user.role === 'admin';
  const submit = async () => {
    if (busy) return;
    if (!reason.trim()) return setNeedReason(true);
    if (isAdmin && !confirmAdmin) return;
    setBusy(true);
    try {
      await banUser(user.id, { reason: reason.trim(), sourceContext: 'profil', sourceId: user.id, confirmAdmin: isAdmin || undefined });
      onDone();
    } catch (err) {
      onError((err as { message?: string }).message ?? 'Le bannissement a échoué.');
      setBusy(false);
    }
  };

  return (
    <>
      <div aria-hidden="true" onClick={() => !busy && onCancel()} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ban-title"
        aria-busy={busy}
        style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 61, width: 'min(460px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4, padding: 18 }}
      >
        <h3 id="ban-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase', margin: '0 0 10px' }}>
          Bannir ce compte
        </h3>
        <p style={{ fontSize: 14, lineHeight: 1.5, margin: '0 0 6px' }}>
          {user.displayName} ne pourra plus se connecter, ses sessions s&apos;arrêtent tout de suite et ses contenus publics sont masqués. La personne est prévenue par e-mail avec le motif.
        </p>
        <p style={{ fontSize: 13, color: 'var(--muted)', margin: '0 0 12px' }}>Contexte : profil</p>
        <label htmlFor="ban-reason" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
          Motif du bannissement
        </label>
        <textarea
          id="ban-reason"
          className="ep-input"
          rows={4}
          maxLength={BAN_REASON_MAX}
          value={reason}
          aria-invalid={needReason}
          aria-describedby={needReason ? 'ban-reason-err' : undefined}
          onChange={(e) => setReason(e.target.value)}
          style={{ width: '100%', resize: 'vertical' }}
        />
        {needReason && (
          <p id="ban-reason-err" role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
            Indiquez le motif du bannissement.
          </p>
        )}
        {isAdmin && (
          <div style={{ marginTop: 12 }}>
            <OnBrandCheckbox checked={confirmAdmin} onChange={(e) => setConfirmAdmin(e.target.checked)} label="Je confirme vouloir bannir un compte admin" />
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
          {busy && (
            <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginRight: 'auto', fontSize: 13, color: 'var(--muted)' }}>
              <Spinner /> Bannissement en cours
            </span>
          )}
          <button ref={cancelRef} type="button" className="ep-btn-secondary" disabled={busy} onClick={onCancel} style={{ minHeight: 44, padding: '0 16px' }}>
            Annuler
          </button>
          <button type="button" className="ep-btn-danger" disabled={busy || (isAdmin && !confirmAdmin)} onClick={() => void submit()} style={{ minHeight: 44, padding: '0 16px' }}>
            Bannir
          </button>
        </div>
      </div>
    </>
  );
}

const cell = { padding: '10px 14px' } as const;
