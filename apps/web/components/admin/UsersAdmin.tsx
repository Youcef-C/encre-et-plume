'use client';

// AD-1: "Utilisateurs" section of the admin console, on the shared AdminTable (server-side search, sort,
// filters, pagination, CSV export). A role change always goes through a confirmation dialog; the API is the
// authority (last-admin guard, admin-only) and a failed change leaves the previous role.
// AD-6: bulk role and sanction actions on a selection; the row sanctions reuse the same dialogs for one person.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ADMIN_USER_STATUSES, ADMIN_USER_STATUS_LABEL, USER_ROLES, type AdminBulkResult, type AdminUserRow, type UserRole } from '@encre-et-plume/shared';
import { changeUserRole, resendUserVerificationEmail } from '../../lib/api';
import { useSession } from '../../lib/session';
import { ROLE_LABELS } from '../../lib/role';
import { canViewAs, viewAs } from '../../lib/viewAs';
import { useModalDialog } from '../../lib/useModalDialog';
import OnBrandSelect from '../form/OnBrandSelect';
import { MenuItem } from '../OverflowMenu';
import { CheckIcon } from '../icons';
import SanctionHistoryDialog from './SanctionHistoryDialog';
import AdminTable, { type AdminBulkAction, type AdminColumn, type AdminFilter } from './table/AdminTable';
import { bulkSummary } from './users/BulkDialog';
import RoleDialog from './users/RoleDialog';
import SanctionDialog, { type SanctionAction } from './users/SanctionDialog';
import LiftDialog from './users/LiftDialog';
import { fmtDateTime } from '../../lib/sanctions';
import Toast from '../Toast';
import InfoTip from '../InfoTip';

const TOAST_MS = 4000;

// OnBrandSelect reads its <option> children directly, so this is called as a function, not rendered.
const roleOptions = () =>
  USER_ROLES.map((r) => (
    <option key={r} value={r}>
      {ROLE_LABELS[r]}
    </option>
  ));

const FILTERS: AdminFilter[] = [
  { key: 'role', label: 'Rôle', kind: 'multi', options: USER_ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] })) },
  { key: 'status', label: 'Statut', kind: 'multi', options: ADMIN_USER_STATUSES.map((st) => ({ value: st, label: ADMIN_USER_STATUS_LABEL[st] })) },
  { key: 'emailVerified', label: 'E-mail vérifié', kind: 'yesno' },
  { key: 'publisherVerified', label: 'Maison vérifiée', kind: 'yesno' },
  { key: 'created', label: 'Inscription', kind: 'daterange' },
];

const yesNo = (v: boolean) =>
  v ? (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <CheckIcon size={14} />
      Oui
    </span>
  ) : (
    <span style={{ color: 'var(--muted2)' }}>Non</span>
  );

const COLUMNS: AdminColumn<AdminUserRow>[] = [
  {
    key: 'name',
    label: 'Nom',
    sortable: true,
    maxWidth: 180,
    render: (u) => (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        {u.avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={u.avatarUrl} alt="" width={28} height={28} style={{ borderRadius: '50%', objectFit: 'cover' }} />
        ) : (
          <span aria-hidden="true" style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--paper)', border: '1px solid var(--line)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700 }}>
            {u.displayName.slice(0, 1).toUpperCase()}
          </span>
        )}
        {u.displayName}
      </span>
    ),
  },
  { key: 'email', label: 'E-mail', sortable: true, maxWidth: 220, render: (u) => <span style={{ color: 'var(--muted)' }}>{u.email}</span> },
  { key: 'role', label: 'Rôle', sortable: true, render: (u) => ROLE_LABELS[u.role] },
  {
    key: 'status',
    label: 'Statut',
    render: (u) => {
      // The cell stays one short line; the reason or the end date sits behind the « ! » icon.
      const end = u.status === 'suspended' && u.suspendedUntil ? `Suspension jusqu'au ${fmtDateTime(u.suspendedUntil)}` : null;
      return (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span style={{ fontWeight: u.status === 'active' ? 500 : 700, color: u.status === 'banned' || u.status === 'suspended' ? 'var(--red-text)' : undefined }}>
            {ADMIN_USER_STATUS_LABEL[u.status]}
          </span>
          {(end || u.banReason) && (
            <InfoTip label={u.banReason ? `Motif : ${u.banReason}` : end!}>
              {[end, u.banReason && `Motif : ${u.banReason}`].filter(Boolean).join('. ')}
            </InfoTip>
          )}
        </span>
      );
    },
  },
  { key: 'emailVerified', label: 'E-mail vérifié', render: (u) => yesNo(u.emailVerified) },
  { key: 'publisherVerified', label: 'Maison vérifiée', render: (u) => (u.role === 'editor' ? yesNo(u.publisherVerified) : null) },
  { key: 'createdAt', label: 'Inscription', sortable: true, render: (u) => new Date(u.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) },
  { key: 'worksPublished', label: 'Œuvres publiées', align: 'right', render: (u) => u.worksPublished },
  { key: 'reportsOpen', label: 'Signalements reçus', align: 'right', render: (u) => (u.reportsOpen > 0 ? <b style={{ color: 'var(--red-text)' }}>{u.reportsOpen}</b> : 0) },
];

const MenuLink = ({ href, children, label, onClick }: { href: string; children: React.ReactNode; label: string; onClick: () => void }) => (
  <Link href={href} role="menuitem" className="ep-menu-item" aria-label={label} onClick={onClick} style={{ display: 'block', padding: '8px 13px', fontSize: 13, textDecoration: 'none' }}>
    {children}
  </Link>
);

type DialogKind = 'role' | 'lift' | SanctionAction;

export default function UsersAdmin() {
  const [history, setHistory] = useState<AdminUserRow | null>(null);
  const [dialog, setDialog] = useState<{ kind: DialogKind; users: AdminUserRow[] } | null>(null);
  const account = useSession().account;
  const me = account?.id;
  const [refreshKey, setRefreshKey] = useState(0);
  // A new key reloads the table and clears its selection (what the bulk `done` does).
  const refresh = () => setRefreshKey((k) => k + 1);
  const [changing, setChanging] = useState<AdminUserRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const say = (message: string) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };

  const confirm = async (next: UserRole) => {
    if (!changing) return;
    setSaving(true);
    try {
      await changeUserRole(changing.id, next);
      say(`Rôle de ${changing.displayName} : ${ROLE_LABELS[next]}.`);
      refresh();
    } catch (err) {
      say((err as { message?: string }).message ?? 'Le changement de rôle a échoué.');
    } finally {
      setSaving(false);
      setChanging(null);
    }
  };

  const resend = async (u: AdminUserRow) => {
    try {
      await resendUserVerificationEmail(u.id);
      say('E-mail de vérification envoyé.');
    } catch (err) {
      say((err as { message?: string }).message ?? 'L’envoi a échoué.');
    }
  };

  const open = (kind: DialogKind) => (users: AdminUserRow[]) => setDialog({ kind, users });
  const finished = (r: AdminBulkResult) => {
    setDialog(null);
    say(bulkSummary(r));
    refresh();
  };
  const bulkActions: AdminBulkAction<AdminUserRow>[] = [
    { label: 'Changer le rôle', intent: 'secondary', onRun: open('role') },
    { label: 'Avertir', intent: 'secondary', onRun: open('warn') },
    { label: 'Suspendre', intent: 'secondary', onRun: open('suspend') },
    { label: 'Bannir', intent: 'danger', onRun: open('ban') },
    { label: 'Lever les sanctions', intent: 'secondary', onRun: open('lift') },
  ];
  const item = (kind: DialogKind, u: AdminUserRow, close: () => void) => () => {
    close();
    open(kind)([u]);
  };

  return (
    <section aria-labelledby="admin-users-title">
      <h2 id="admin-users-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Utilisateurs
      </h2>

      <AdminTable<AdminUserRow>
        path="/admin/users"
        title="Comptes"
        countLabel={(n) => (n === 1 ? '1 compte' : `${n} comptes`)}
        columns={COLUMNS}
        filters={FILTERS}
        searchPlaceholder="Nom, e-mail ou adresse du profil"
        rowHref={(u) => `/admin/utilisateurs/${u.id}`}
        empty="Aucun compte ne correspond."
        canExport
        refreshKey={refreshKey}
        bulkActions={bulkActions}
        rowActions={(u, close) => (
          <>
            <MenuLink href={`/admin/utilisateurs/${u.id}`} label={`Voir la fiche de ${u.displayName}`} onClick={close}>Voir la fiche</MenuLink>
            {/* A banned account's profile is not public (it 404s). */}
            {u.status !== 'banned' && <MenuLink href={`/${u.slug}`} label={`Voir le profil public de ${u.displayName}`} onClick={close}>Voir le profil public</MenuLink>}
            {canViewAs(account, u) && (
              <MenuItem ariaLabel={`Voir en tant que ${u.displayName}`} onClick={() => { close(); void viewAs(u, say); }}>Voir en tant que</MenuItem>
            )}
            <MenuItem ariaLabel={`Changer le rôle de ${u.displayName}`} onClick={() => { close(); setChanging(u); }}>Changer le rôle</MenuItem>
            {/* Never oneself nor an admin account (the API skips them too); a banned account has nothing left to sanction. */}
            {u.id !== me && u.role !== 'admin' && u.status !== 'banned' && (
              <>
                <MenuItem ariaLabel={`Avertir ${u.displayName}`} onClick={item('warn', u, close)}>Avertir</MenuItem>
                <MenuItem ariaLabel={`Suspendre ${u.displayName}`} onClick={item('suspend', u, close)}>Suspendre</MenuItem>
                <MenuItem accent ariaLabel={`Bannir ${u.displayName}`} onClick={item('ban', u, close)}>Bannir</MenuItem>
              </>
            )}
            {u.id !== me && u.sanctionTypes.length > 0 && (
              <MenuItem ariaLabel={`Lever la sanction de ${u.displayName}`} onClick={item('lift', u, close)}>Lever la sanction</MenuItem>
            )}
            {!u.emailVerified && (
              <MenuItem ariaLabel={`Renvoyer l’e-mail de vérification à ${u.displayName}`} onClick={() => { close(); void resend(u); }}>Renvoyer l’e-mail de vérification</MenuItem>
            )}
            <MenuItem ariaLabel={`Historique des sanctions de ${u.displayName}`} onClick={() => { close(); setHistory(u); }}>Historique des sanctions</MenuItem>
            <MenuLink href={`/admin/journal/${u.id}`} label={`Journal d'activité de ${u.displayName}`} onClick={close}>Journal</MenuLink>
            <MenuLink href={`/admin/messages/personne/${u.id}`} label={`Conversations de ${u.displayName}`} onClick={close}>Messages</MenuLink>
            <MenuLink href={`/admin/finances/utilisateurs/${u.id}`} label={`Finances de ${u.displayName}`} onClick={close}>Finances</MenuLink>
          </>
        )}
      />

      {changing && <RoleConfirmDialog key={changing.id} user={changing} saving={saving} onCancel={() => setChanging(null)} onConfirm={(r) => void confirm(r)} />}

      {history && <SanctionHistoryDialog user={history} onClose={() => setHistory(null)} onChanged={refresh} />}
      {dialog?.kind === 'role' && <RoleDialog users={dialog.users} onClose={() => setDialog(null)} onDone={finished} />}
      {dialog?.kind === 'lift' && <LiftDialog users={dialog.users} onClose={() => setDialog(null)} onDone={finished} />}
      {(dialog?.kind === 'warn' || dialog?.kind === 'suspend' || dialog?.kind === 'ban') && (
        <SanctionDialog action={dialog.kind} users={dialog.users} onClose={() => setDialog(null)} onDone={finished} />
      )}

      <Toast message={toast} />
    </section>
  );
}

// Privilege order for the confirm button intent (editor sits below the rédaction staff).
const RANK: Record<UserRole, number> = { utilisateur: 0, editor: 1, maintainer: 2, admin: 3 };

/** One person's role change (the users table row action and the user page): current role preselected, Confirmer
 *  disabled until it changes, danger when lowering. */
export function RoleConfirmDialog({ user, saving, onCancel, onConfirm }: {
  user: AdminUserRow;
  saving: boolean;
  onCancel: () => void;
  onConfirm: (role: UserRole) => void;
}) {
  const [next, setNext] = useState<UserRole>(user.role);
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
        <OnBrandSelect aria-label={`Nouveau rôle de ${user.displayName}`} value={next} onChange={(e) => setNext(e.target.value as UserRole)} style={{ minHeight: 44, width: '100%', marginBottom: 12 }}>
          {roleOptions()}
        </OnBrandSelect>
        <p style={{ fontSize: 14, lineHeight: 1.5, margin: '0 0 16px' }}>
          {next === user.role
            ? `${user.displayName} est actuellement : ${ROLE_LABELS[user.role]}.`
            : `${user.displayName} passera de ${ROLE_LABELS[user.role]} à ${ROLE_LABELS[next]}. Le changement s'applique dès sa prochaine requête.`}
        </p>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
          <button ref={cancelRef} type="button" className="ep-btn-secondary" disabled={saving} onClick={onCancel} style={{ minHeight: 44, padding: '0 16px' }}>
            Annuler
          </button>
          <button type="button" className={lowering ? 'ep-btn-danger' : 'ep-btn-primary'} disabled={saving || next === user.role} onClick={() => onConfirm(next)} style={{ minHeight: 44, padding: '0 16px' }}>
            Confirmer
          </button>
        </div>
      </div>
    </>
  );
}
