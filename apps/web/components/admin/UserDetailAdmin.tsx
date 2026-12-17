'use client';

// AD-1: one person's page in the back office: identity and status in the header, the moderation actions (the same
// dialogs as the users table, here for one person), and the tabs behind it: overview, sanctions, works and projects,
// reports, finances, activity log and messages. Each tab fetches only when opened.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ADMIN_USER_STATUS_LABEL, type AdminBulkResult, type AdminUserDetail, type UserRole } from '@encre-et-plume/shared';
import { changeUserRole, getAdminUserDetail, getFinanceUserSummary, resendUserVerificationEmail } from '../../lib/api';
import { ROLE_LABELS } from '../../lib/role';
import { useSession } from '../../lib/session';
import { canViewAs, viewAs } from '../../lib/viewAs';
import { fmtDateTime } from '../../lib/sanctions';
import { useFetchState } from '../../lib/useFetchState';
import { GENERIC_ERROR } from '../../lib/apiError';
import InfoTip from '../InfoTip';
import Parts from '../Parts';
import Toast from '../Toast';
import { PersonActionLog } from './ActionLogAdmin';
import { euros } from './finance/shared';
import SanctionHistoryDialog from './SanctionHistoryDialog';
import { bulkSummary } from './users/BulkDialog';
import LiftDialog from './users/LiftDialog';
import SanctionDialog, { type SanctionAction } from './users/SanctionDialog';
import { RoleConfirmDialog } from './UsersAdmin';

const TABS = ['Aperçu', 'Sanctions', 'Œuvres et projets', 'Signalements', 'Finances', 'Journal', 'Messages'] as const;
type Tab = (typeof TABS)[number];
type DialogKind = 'role' | 'lift' | SanctionAction;

const SANCTION_TYPE_LABEL = { warning: 'Avertissement', suspension: 'Suspension', ban: 'Bannissement' } as const;
const link = { minHeight: 44, display: 'inline-flex', alignItems: 'center' } as const;

export default function UserDetailAdmin({ id }: { id: string }) {
  const { state, data: user, error, retry } = useFetchState(() => getAdminUserDetail(id), [id]);
  const account = useSession().account;
  const me = account?.id;
  const [tab, setTab] = useState<Tab>('Aperçu');
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [history, setHistory] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const say = (m: string) => {
    setToast(m);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 4000);
  };

  if (state === 'error') {
    const missing = (error as { statusCode?: number } | null)?.statusCode === 404;
    return (
      <section>
        <p role="alert" style={{ color: 'var(--red-text)', fontWeight: 700 }}>{missing ? 'Compte introuvable.' : GENERIC_ERROR}</p>
        {!missing && (
          <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px', marginBottom: 8 }}>
            Réessayer
          </button>
        )}
        <Link href="/admin/utilisateurs" style={link}>Retour aux utilisateurs</Link>
      </section>
    );
  }
  if (!user) return <p role="status" aria-busy="true" style={{ color: 'var(--muted)' }}>Chargement du compte</p>;

  const finished = (r: AdminBulkResult) => {
    setDialog(null);
    say(bulkSummary(r));
    retry();
  };
  const sanctionable = user.id !== me && user.role !== 'admin' && user.status !== 'banned';
  const end = user.status === 'suspended' && user.suspendedUntil ? `Suspension jusqu'au ${fmtDateTime(user.suspendedUntil)}` : null;
  const changeRole = async (next: UserRole) => {
    setSaving(true);
    try {
      await changeUserRole(user.id, next);
      say(`Rôle de ${user.displayName} : ${ROLE_LABELS[next]}.`);
      retry();
    } catch (err) {
      say((err as { message?: string }).message ?? 'Le changement de rôle a échoué.');
    } finally {
      setSaving(false);
      setDialog(null);
    }
  };
  const resend = async () => {
    try {
      await resendUserVerificationEmail(user.id);
      say('E-mail de vérification envoyé.');
    } catch (err) {
      say((err as { message?: string }).message ?? 'L’envoi a échoué.');
    }
  };

  const onTabKey = (e: React.KeyboardEvent, i: number) => {
    const next = e.key === 'ArrowRight' ? (i + 1) % TABS.length : e.key === 'ArrowLeft' ? (i + TABS.length - 1) % TABS.length : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    setTab(TABS[next]);
    tabRefs.current[next]?.focus();
  };

  const btn = (kind: DialogKind, label: string, cls = 'ep-btn-compact--secondary') => (
    <button type="button" className={`ep-btn-compact ${cls}`} onClick={() => setDialog(kind)} style={{ minHeight: 44, padding: '0 14px' }}>
      {label}
    </button>
  );

  return (
    <section aria-labelledby="admin-user-title">
      <Link href="/admin/utilisateurs" style={{ ...link, fontSize: 13 }}>Utilisateurs</Link>
      <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, margin: '4px 0 16px' }}>
        <div>
          <h2 id="admin-user-title" className="ep-page-title" style={{ fontSize: 28, margin: 0 }}>{user.displayName}</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--muted)', overflowWrap: 'anywhere' }}>{user.email}</p>
          <p style={{ margin: '8px 0 0', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, fontSize: 13 }}>
            <b>{ROLE_LABELS[user.role]}</b>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <b style={{ color: user.status === 'banned' || user.status === 'suspended' ? 'var(--red-text)' : undefined }}>{ADMIN_USER_STATUS_LABEL[user.status]}</b>
              {(end || user.banReason) && (
                <InfoTip label={user.banReason ? `Motif : ${user.banReason}` : end!}>{[end, user.banReason && `Motif : ${user.banReason}`].filter(Boolean).join('. ')}</InfoTip>
              )}
            </span>
            <span>{user.emailVerified ? 'E-mail vérifié' : 'E-mail non vérifié'}</span>
            {user.role === 'editor' && <span>{user.publisherVerified ? 'Maison vérifiée' : 'Maison non vérifiée'}</span>}
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {canViewAs(account, user) && (
            <button
              type="button"
              className="ep-btn-compact ep-btn-compact--dark"
              onClick={() => void viewAs(user, say)}
              style={{ minHeight: 44, padding: '0 14px' }}
            >
              Voir en tant que
            </button>
          )}
          {btn('role', 'Changer le rôle')}
          {sanctionable && (
            <>
              {btn('warn', 'Avertir')}
              {btn('suspend', 'Suspendre')}
              {btn('ban', 'Bannir', 'ep-btn-compact--danger')}
            </>
          )}
          {user.id !== me && user.sanctionTypes.length > 0 && btn('lift', 'Lever la sanction')}
          {!user.emailVerified && (
            <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={() => void resend()} style={{ minHeight: 44, padding: '0 14px' }}>
              Renvoyer l’e-mail de vérification
            </button>
          )}
        </div>
      </header>

      <div role="tablist" aria-label="Sections de la fiche" style={{ display: 'flex', flexWrap: 'wrap', borderBottom: '1px solid var(--line)', marginBottom: 16 }}>
        {TABS.map((t, i) => (
          <button
            key={t}
            ref={(el) => { tabRefs.current[i] = el; }}
            type="button"
            role="tab"
            id={`user-tab-${i}`}
            aria-selected={t === tab}
            aria-controls="user-tabpanel"
            tabIndex={t === tab ? 0 : -1}
            onClick={() => setTab(t)}
            onKeyDown={(e) => onTabKey(e, i)}
            style={{ font: 'inherit', minHeight: 44, padding: '0 14px', background: 'none', border: 0, borderBottom: `2px solid ${t === tab ? 'var(--ink)' : 'transparent'}`, marginBottom: -1, fontWeight: t === tab ? 700 : 500, color: 'inherit', cursor: 'pointer' }}
          >
            {t}
          </button>
        ))}
      </div>

      <div id="user-tabpanel" role="tabpanel" aria-labelledby={`user-tab-${TABS.indexOf(tab)}`}>
        {tab === 'Aperçu' && <Overview user={user} />}
        {tab === 'Sanctions' && <SanctionsTab user={user} onHistory={() => setHistory(true)} />}
        {tab === 'Œuvres et projets' && <WorksTab user={user} />}
        {tab === 'Signalements' && <ReportsTab user={user} />}
        {tab === 'Finances' && <FinanceTab id={user.id} />}
        {tab === 'Journal' && <PersonActionLog id={user.id} embedded />}
        {tab === 'Messages' && (
          <Link href={`/admin/messages/personne/${user.id}`} style={link}>Voir les conversations de {user.displayName}</Link>
        )}
      </div>

      {dialog === 'role' && <RoleConfirmDialog user={user} saving={saving} onCancel={() => setDialog(null)} onConfirm={(r) => void changeRole(r)} />}
      {dialog === 'lift' && <LiftDialog users={[user]} onClose={() => setDialog(null)} onDone={finished} />}
      {(dialog === 'warn' || dialog === 'suspend' || dialog === 'ban') && <SanctionDialog action={dialog} users={[user]} onClose={() => setDialog(null)} onDone={finished} />}
      {history && <SanctionHistoryDialog user={user} onClose={() => setHistory(false)} onChanged={retry} />}
      <Toast message={toast} />
    </section>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

function Overview({ user }: { user: AdminUserDetail }) {
  const c = user.counts;
  const facts: [string, string | number][] = [
    ['Inscription', day(user.createdAt)],
    ['E-mail vérifié le', user.emailVerifiedAt ? day(user.emailVerifiedAt) : 'Non vérifié'],
    ['Œuvres publiées', c.worksPublished],
    ['Projets', c.projects],
    ['Abonnés', c.followers],
    ['Signalements faits', c.reportsFiled],
    ['Signalements reçus', c.reportsReceived],
    ['Sanctions', c.sanctions],
  ];
  return (
    <>
      <dl className="ep-card" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14, margin: '0 0 12px', padding: 16 }}>
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt style={{ fontSize: 12, color: 'var(--muted)' }}>{k}</dt>
            <dd style={{ margin: 0, fontWeight: 700 }}>{v}</dd>
          </div>
        ))}
      </dl>
      {/* A banned account's profile is not public (it 404s): no link to it. */}
      {user.status !== 'banned' && <Link href={`/${user.slug}`} style={link}>Voir le profil public</Link>}
    </>
  );
}

function SanctionsTab({ user, onHistory }: { user: AdminUserDetail; onHistory: () => void }) {
  return (
    <>
      {user.activeSanctions.length === 0 ? (
        <p style={{ color: 'var(--muted)' }}>Aucune sanction active.</p>
      ) : (
        <ul className="ep-card" style={{ listStyle: 'none', margin: '0 0 12px', padding: 0 }}>
          {user.activeSanctions.map((s) => (
            <li key={s.id} style={{ padding: '10px 14px', borderBottom: '1px solid var(--line)' }}>
              <Parts items={[SANCTION_TYPE_LABEL[s.type], s.endsAt ? `jusqu'au ${fmtDateTime(s.endsAt)}` : null, s.reason]} />
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={onHistory} style={{ minHeight: 44, padding: '0 14px' }}>
        Historique des sanctions
      </button>
    </>
  );
}

function WorksTab({ user }: { user: AdminUserDetail }) {
  const list = (title: string, empty: string, items: { id: string; label: string; href: string | null; note?: string }[]) => (
    <div style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 14, margin: '0 0 6px' }}>{title}</h3>
      {items.length === 0 ? (
        <p style={{ color: 'var(--muted)', margin: 0 }}>{empty}</p>
      ) : (
        <ul className="ep-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {items.map((i) => (
            <li key={i.id} style={{ borderBottom: '1px solid var(--line)', padding: '4px 14px', minHeight: 44, display: 'flex', alignItems: 'center', gap: 10 }}>
              {i.href ? <Link href={i.href}>{i.label}</Link> : i.label}
              {i.note && <span style={{ color: 'var(--muted)', fontSize: 12 }}>{i.note}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
  return (
    <>
      {/* Only public pages are linked: an unpublished work 404s, and the studio is open to the project's members only. */}
      {list('Œuvres', 'Aucune œuvre.', user.works.map((w) => ({ id: w.id, label: w.title, href: w.publishedAt ? `/oeuvre/${w.slug}` : null, note: w.publishedAt ? `Publiée le ${day(w.publishedAt)}` : 'Non publiée' })))}
      {list('Projets', 'Aucun projet.', user.projects.map((p) => ({ id: p.id, label: p.title, href: null })))}
    </>
  );
}

function ReportsTab({ user }: { user: AdminUserDetail }) {
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      <li>
        <Link href={`/admin/signalements?target=${user.id}`} style={link}>Signalements reçus ({user.counts.reportsReceived})</Link>
      </li>
      <li>
        <Link href={`/admin/signalements?reporter=${user.id}`} style={link}>Signalements faits ({user.counts.reportsFiled})</Link>
      </li>
    </ul>
  );
}

function FinanceTab({ id }: { id: string }) {
  const { state, data, retry } = useFetchState(() => getFinanceUserSummary(id), [id]);
  if (state === 'error') {
    return (
      <p role="alert" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
        Impossible de charger les finances.{' '}
        <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={retry} style={{ minHeight: 44, padding: '0 14px' }}>Réessayer</button>
      </p>
    );
  }
  if (!data) return <p role="status" aria-busy="true" style={{ color: 'var(--muted)' }}>Chargement des finances</p>;
  return (
    <>
      <dl className="ep-card" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14, margin: '0 0 12px', padding: 16 }}>
        {([
          ['Paiements', `${data.payments.count}, ${euros(data.payments.totalCents)}`],
          ['Dons', `${data.donations.count}, ${euros(data.donations.totalCents)}`],
          ['Solde disponible', euros(data.balance.availableCents)],
          ['En attente', euros(data.balance.pendingCents)],
        ] as const).map(([k, v]) => (
          <div key={k}>
            <dt style={{ fontSize: 12, color: 'var(--muted)' }}>{k}</dt>
            <dd style={{ margin: 0, fontWeight: 700 }}>{v}</dd>
          </div>
        ))}
      </dl>
      <Link href={`/admin/finances/utilisateurs/${id}`} style={link}>Voir le détail des finances</Link>
    </>
  );
}
