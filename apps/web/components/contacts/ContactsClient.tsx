'use client';

// MC-8 — "Contacts & connexions" (route /contacts). Replica of the redesign P13 « CONTACTS »: the
// eyebrow + Anton title with the « Chercher quelqu’un » field, a tab row ruled in ink (Contacts ·
// Demandes · Envoyées · Suggestions, with count chips), the striped contact list on a surface card,
// and the aside « Demandes reçues » + « Suggestions » panels. Four live feeds (GET /contacts,
// /connections/requests incoming + outgoing, /connections/suggestions) and a debounced scoped people
// search (GET /people/search) whose results replace the list while a query is live. The « ⋯ » menu is
// the shared anchored OverflowMenu; « Retirer de mes contacts » confirms inline, without a modal.
// Deviation: « Proposer une collab » (MC-3 Mode A) is not drawn — kept as a secondary button by the
// search so the recipient-less invite flow stays reachable.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  SEARCH_MIN_QUERY_LENGTH,
  type ConnectionRequestItem,
  type ConnectionState,
  type ContactItem,
  type CreatorRole,
  type MatchSuggestion,
  type PeopleSearchItem,
} from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { useMessaging } from '../../lib/messaging';
import * as api from '../../lib/api';
import { ROLE_LABEL } from '../../lib/calls';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { usePersonalAction } from '../../lib/usePersonalAction';
import { relativeTime } from '../../lib/notifications';
import BlockConfirmModal from '../blocks/BlockConfirmModal';
import InviteModal from '../collab/InviteModal';
import OverflowMenu, { MenuItem } from '../OverflowMenu';
import { dotAvatar, asideCard, asideEyebrow } from '../oeuvre/Sidebar';
import { SearchIcon } from '../icons';
import './contacts.css';
import Parts from '../Parts';

type PanelState = 'loading' | 'ready' | 'error';
type TabKey = 'contacts' | 'demandes' | 'envoyees' | 'suggestions';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'contacts', label: 'Contacts' },
  { key: 'demandes', label: 'Demandes' },
  { key: 'envoyees', label: 'Envoyées' },
  { key: 'suggestions', label: 'Suggestions' },
];

const SEARCH_DEBOUNCE_MS = 300;
/** The aside previews; the full lists live behind their tabs. */
const ASIDE_MAX = 3;

// ─── shared bits ────────────────────────────────────────────────────────────────────────────────

const nameLink: React.CSSProperties = { fontSize: 14, fontWeight: 700, color: 'var(--ink)', textDecoration: 'none' };
const meta: React.CSSProperties = { fontSize: 11, color: 'var(--muted2)' };
// Compact sizes as drawn (11px / 7px 11px); colour comes from the .ep-btn-compact--* intent class.
const rowBtn: React.CSSProperties = { fontSize: 11, padding: '7px 11px', whiteSpace: 'nowrap' };
const asideBtn: React.CSSProperties = { flex: 1, fontSize: 11, padding: 7 };
const separator = <div role="separator" style={{ height: 1, background: 'var(--line)', margin: '5px 0' }} />;
const menuLink: React.CSSProperties = { display: 'block', padding: '8px 13px', fontSize: 13, color: 'var(--ink)', textDecoration: 'none' };

function Avatar({ url, size = 38, online }: { url: string | null; size?: number; online?: boolean }) {
  return (
    <span aria-hidden="true" style={{ position: 'relative', flex: 'none' }}>
      <span style={{ ...dotAvatar(size, url), display: 'block' }} />
      {online !== undefined && (
        <span
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: 11,
            height: 11,
            borderRadius: '50%',
            border: '2px solid var(--surface)',
            background: online ? 'var(--green)' : 'var(--muted2)',
          }}
        />
      )}
    </span>
  );
}

function Who({ slug, name, children }: { slug: string; name: string; children?: React.ReactNode }) {
  return (
    <span className="ct-row-who" style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Link href={`/${slug}`} style={nameLink}>
        {name}
      </Link>
      {children}
    </span>
  );
}

function RoleCell({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return (
    <span className="ct-row-role" style={{ fontSize: 12, color: 'var(--muted2)', flex: 'none' }}>
      {children}
    </span>
  );
}

function ErrorPanel({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" style={{ padding: '20px 16px' }}>
      <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>{message}</p>
      <button type="button" onClick={onRetry} className="ep-btn-primary">
        Réessayer
      </button>
    </div>
  );
}

function EmptyPanel({ title, hint }: { title: string; hint?: string }) {
  return (
    <div style={{ padding: '28px 16px', color: 'var(--muted)' }}>
      <p style={{ fontSize: 15, fontWeight: 700, margin: 0, color: 'var(--ink)' }}>{title}</p>
      {hint && <p style={{ fontSize: 13, margin: '6px 0 0' }}>{hint}</p>}
    </div>
  );
}

function LoadingList({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <ul role="status" aria-label={label} className="ct-list">
      {Array.from({ length: rows }).map((_, i) => (
        <li key={i} aria-hidden="true" className="ct-row ep-skeleton-delayed" style={{ height: 64 }}>
          <span style={{ ...dotAvatar(38, null), opacity: 0.5 }} />
          <span style={{ flex: 1, height: 12, maxWidth: 180, borderRadius: 4, background: 'var(--chip)' }} />
        </li>
      ))}
    </ul>
  );
}

// Presence as words, never colour alone (FE-7): « en ligne » / « hors ligne », then « Vu il y a 3 h ».
function presence(p: ContactItem['presence']): { text: string; online: boolean; seen: string | null } {
  if (p.online) return { text: 'en ligne', online: true, seen: null };
  return { text: 'hors ligne', online: false, seen: p.lastSeen ? `Vu ${relativeTime(p.lastSeen)}` : null };
}

// ─── Contacts row ───────────────────────────────────────────────────────────────────────────────

function ContactRow({
  contact,
  onRemove,
  onBlock,
  onReport,
}: {
  contact: ContactItem;
  onRemove: (contact: ContactItem) => void;
  onBlock: (contact: ContactItem) => void;
  onReport: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const { openDm } = useMessaging();

  const { text, online, seen } = presence(contact.presence);
  const context = [contact.city, contact.mutualProjects > 0 && `${contact.mutualProjects} projet${contact.mutualProjects > 1 ? 's' : ''} en commun`].filter(Boolean);

  return (
    <li className="ct-row">
      <Avatar url={contact.avatarUrl} online={online} />
      <Who slug={contact.slug} name={contact.name}>
        <span style={{ fontSize: 12, color: online ? 'var(--green)' : 'var(--muted2)', fontWeight: online ? 700 : 400 }}>{text}</span>
        {seen ? <span style={meta}>{seen}</span> : context.length > 0 && <Parts items={context} style={meta} />}
      </Who>
      <RoleCell>{contact.role && ROLE_LABEL[contact.role]}</RoleCell>

      <span className="ct-row-actions">
        {confirming ? (
          <span role="group" aria-label={`Confirmer le retrait de ${contact.name}`} style={{ display: 'flex', gap: 6 }}>
            <button type="button" onClick={() => onRemove(contact)} className="ep-btn-compact ep-btn-compact--danger" style={rowBtn}>
              Confirmer
            </button>
            <button type="button" onClick={() => setConfirming(false)} className="ep-btn-compact ep-btn-compact--secondary" style={rowBtn}>
              Annuler
            </button>
          </span>
        ) : (
          <>
            {/* MC-9: opens (or starts) the DM in the floating widget. */}
            <button
              type="button"
              aria-label={`Message à ${contact.name}`}
              className="ep-btn-compact ep-btn-compact--secondary"
              style={rowBtn}
              onClick={() => void openDm(contact.userId)}
            >
              Message
            </button>
            <OverflowMenu
              label={`Actions pour ${contact.name}`}
              width={250}
              triggerStyle={{ fontSize: 11, fontWeight: 700, minWidth: 32, minHeight: 32, padding: '0 10px' }}
            >
              {(close) => (
                <>
                  <Link href={`/${contact.slug}`} role="menuitem" className="ep-menu-item" onClick={close} style={menuLink}>
                    Voir le profil
                  </Link>
                  <MenuItem
                    onClick={() => {
                      close();
                      void openDm(contact.userId);
                    }}
                  >
                    Envoyer un message
                  </MenuItem>
                  {/* The profile opens on its « Œuvres publiées » tab. */}
                  <Link href={`/${contact.slug}`} role="menuitem" className="ep-menu-item" onClick={close} style={menuLink}>
                    Voir ses œuvres
                  </Link>
                  {separator}
                  <MenuItem
                    onClick={() => {
                      close();
                      setConfirming(true);
                    }}
                  >
                    Retirer de mes contacts
                  </MenuItem>
                  <MenuItem
                    ariaLabel={`Bloquer ${contact.name}`}
                    onClick={() => {
                      close();
                      setBlockOpen(true);
                    }}
                  >
                    Bloquer
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      close();
                      onReport();
                    }}
                  >
                    Signaler
                  </MenuItem>
                </>
              )}
            </OverflowMenu>
          </>
        )}
      </span>
      {blockOpen && (
        <BlockConfirmModal
          user={{ userId: contact.userId, name: contact.name }}
          onClose={() => setBlockOpen(false)}
          onBlocked={() => {
            setBlockOpen(false);
            onBlock(contact);
          }}
        />
      )}
    </li>
  );
}

// ─── Demandes / Envoyées / Suggestions / search rows ────────────────────────────────────────────

function DecideButtons({
  req,
  onDecide,
  style,
}: {
  req: ConnectionRequestItem;
  onDecide: (req: ConnectionRequestItem, status: 'accepted' | 'declined') => void;
  style: React.CSSProperties;
}) {
  return (
    <>
      <button
        type="button"
        onClick={() => onDecide(req, 'accepted')}
        aria-label={`Accepter la demande de ${req.from.name}`}
        className="ep-btn-compact ep-btn-compact--primary"
        style={style}
      >
        Accepter
      </button>
      <button
        type="button"
        onClick={() => onDecide(req, 'declined')}
        aria-label={`Refuser la demande de ${req.from.name}`}
        className="ep-btn-compact ep-btn-compact--secondary"
        style={style}
      >
        Refuser
      </button>
    </>
  );
}

function RequestRow({ req, onDecide }: { req: ConnectionRequestItem; onDecide: (req: ConnectionRequestItem, status: 'accepted' | 'declined') => void }) {
  return (
    <li className="ct-row">
      <Avatar url={req.from.avatarUrl} />
      <Who slug={req.from.slug} name={req.from.name}>
        {req.context && <span style={{ fontSize: 12, color: 'var(--muted)' }}>{req.context}</span>}
      </Who>
      <RoleCell>{req.from.role && ROLE_LABEL[req.from.role]}</RoleCell>
      <span className="ct-row-actions">
        <DecideButtons req={req} onDecide={onDecide} style={rowBtn} />
      </span>
    </li>
  );
}

// `req.from` is mapped server-side to the ADDRESSEE (the person we asked), so the copy reads from the
// sender's side and the withdraw keys on `req.from.userId` (DELETE /connections/requests/sent/:id).
function SentRequestRow({ req, onWithdraw }: { req: ConnectionRequestItem; onWithdraw: (req: ConnectionRequestItem) => void }) {
  return (
    <li className="ct-row">
      <Avatar url={req.from.avatarUrl} />
      <Who slug={req.from.slug} name={req.from.name}>
        <span style={{ fontSize: 12, color: 'var(--muted)' }}>Demande de connexion envoyée</span>
      </Who>
      <RoleCell>{req.from.role && ROLE_LABEL[req.from.role]}</RoleCell>
      <span className="ct-row-actions">
        <span style={{ fontSize: 10, fontWeight: 700, background: 'var(--chip)', borderRadius: 4, padding: '2px 7px', whiteSpace: 'nowrap' }}>
          En attente
        </span>
        <button
          type="button"
          onClick={() => onWithdraw(req)}
          aria-label={`Retirer la demande envoyée à ${req.from.name}`}
          className="ep-btn-compact ep-btn-compact--secondary"
          style={rowBtn}
        >
          Retirer
        </button>
      </span>
    </li>
  );
}

function ConnectButton({ name, onClick, style = rowBtn }: { name: string; onClick: () => void; style?: React.CSSProperties }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Se connecter avec ${name}`}
      className="ep-btn-compact ep-btn-compact--secondary"
      style={style}
    >
      Connecter
    </button>
  );
}

function SuggestionRow({ item, onConnect }: { item: MatchSuggestion; onConnect: (item: MatchSuggestion) => void }) {
  return (
    <li className="ct-row">
      <Avatar url={item.avatarUrl} />
      <Who slug={item.slug} name={item.name}>
        <span style={meta}>{item.reason}</span>
      </Who>
      <RoleCell>
        <Parts items={[ROLE_LABEL[item.role], item.genre]} />
      </RoleCell>
      <span className="ct-row-actions">
        <ConnectButton name={item.name} onClick={() => onConnect(item)} />
      </span>
    </li>
  );
}

function SearchResultRow({
  item,
  onConnect,
  onRespond,
}: {
  item: PeopleSearchItem;
  onConnect: (item: PeopleSearchItem) => void;
  onRespond: () => void;
}) {
  function cta(state: ConnectionState) {
    switch (state) {
      case 'none':
        return <ConnectButton name={item.name} onClick={() => onConnect(item)} />;
      case 'pending_out':
        return (
          <button type="button" disabled aria-label={`Demande envoyée à ${item.name}`} className="ep-btn-compact ep-btn-compact--secondary" style={rowBtn}>
            Demande envoyée
          </button>
        );
      case 'pending_in':
        return (
          <button type="button" onClick={onRespond} aria-label={`Répondre à la demande de ${item.name}`} className="ep-btn-compact ep-btn-compact--secondary" style={rowBtn}>
            Répondre
          </button>
        );
      case 'connected':
        return <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted2)' }}>Déjà en contact</span>;
    }
  }

  return (
    <li className="ct-row">
      <Avatar url={item.avatarUrl} />
      <Who slug={item.slug} name={item.name}>
        {item.location && <span style={meta}>{item.location}</span>}
      </Who>
      <RoleCell>{item.role && ROLE_LABEL[item.role]}</RoleCell>
      <span className="ct-row-actions">{cta(item.connectionState)}</span>
    </li>
  );
}

// ─── Client ─────────────────────────────────────────────────────────────────────────────────────

// Stable empty arrays so `useOverride`'s base identity doesn't change every render.
const NO_CONTACTS: ContactItem[] = [];
const NO_REQUESTS: ConnectionRequestItem[] = [];
const NO_SUGGESTIONS: MatchSuggestion[] = [];

export default function ContactsClient() {
  const { account, loading: sessionLoading } = useSession();

  const [tab, setTab] = useState<TabKey>('contacts');
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // DR-14: four independent feeds through the shared hook — a transient failure keeps that panel's
  // skeleton and retries; the optimistic accept/refuse/remove edits layer on top of each.
  const contactsFeed = useFetchState(() => (account ? api.getContacts() : Promise.resolve(null)), [account]);
  const requestsFeed = useFetchState(() => (account ? api.getConnectionRequests() : Promise.resolve(null)), [account]);
  const sentFeed = useFetchState(() => (account ? api.getConnectionRequests('outgoing') : Promise.resolve(null)), [account]);
  const suggestionsFeed = useFetchState(() => (account ? api.getConnectionSuggestions() : Promise.resolve(null)), [account]);

  const [contacts, setContacts] = useOverride<ContactItem[]>(contactsFeed.data?.items ?? NO_CONTACTS);
  const [requests, setRequests] = useOverride<ConnectionRequestItem[]>(requestsFeed.data?.items ?? NO_REQUESTS);
  const [sentRequests, setSentRequests] = useOverride<ConnectionRequestItem[]>(sentFeed.data?.items ?? NO_REQUESTS);
  const [suggestions, setSuggestions] = useOverride<MatchSuggestion[]>(suggestionsFeed.data?.items ?? NO_SUGGESTIONS);
  const incompleteProfile = suggestionsFeed.data?.incompleteProfile ?? false;

  const contactsState: PanelState = contactsFeed.state;
  const requestsState: PanelState = requestsFeed.state;
  const sentState: PanelState = sentFeed.state;
  const suggestionsState: PanelState = suggestionsFeed.state;

  const [actionError, setActionError] = useState('');
  const [announce, setAnnounce] = useState('');
  // PUB-6 « Signaler » is not built yet: the app-wide personal-action stub (« Bientôt disponible »).
  const report = usePersonalAction(account);

  // MC-3 Mode A — recipient-less "Proposer une collab" launches InviteModal in picker mode.
  const [inviteOpen, setInviteOpen] = useState(false);

  // Scoped people search (debounced, auto-applied — repo filter convention).
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [results, setResults] = useState<PeopleSearchItem[]>([]);
  const [searchState, setSearchState] = useState<PanelState>('ready');

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  const searching = debouncedQuery.trim().length >= SEARCH_MIN_QUERY_LENGTH;

  useEffect(() => {
    if (!account) return;
    const q = debouncedQuery.trim();
    if (q.length < SEARCH_MIN_QUERY_LENGTH) {
      setResults([]);
      return;
    }
    let cancelled = false;
    setSearchState('loading');
    api
      .searchPeople(q)
      .then((res) => {
        if (cancelled) return;
        setResults(res.items);
        setSearchState('ready');
      })
      .catch(() => !cancelled && setSearchState('error'));
    return () => {
      cancelled = true;
    };
  }, [account, debouncedQuery]);

  function handleTabKeyDown(e: React.KeyboardEvent, idx: number) {
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    else return;
    e.preventDefault();
    setTab(TABS[next].key);
    tabRefs.current[next]?.focus();
  }

  // ── mutations (optimistic with rollback + a single live alert) ──

  function decideRequest(req: ConnectionRequestItem, status: 'accepted' | 'declined') {
    setActionError('');
    setRequests((prev) => prev.filter((r) => r.id !== req.id));
    if (status === 'accepted') {
      const newContact: ContactItem = {
        userId: req.from.userId,
        slug: req.from.slug,
        name: req.from.name,
        avatarUrl: req.from.avatarUrl,
        role: req.from.role,
        city: null,
        mutualProjects: 0,
        presence: { online: false, lastSeen: null },
      };
      setContacts((prev) => (prev.some((c) => c.userId === newContact.userId) ? prev : [...prev, newContact]));
      setAnnounce(`${req.from.name} a rejoint vos contacts.`);
    } else {
      setAnnounce(`Demande de ${req.from.name} refusée.`);
    }
    api.decideConnectionRequest(req.id, status).catch(() => {
      setRequests((prev) => [req, ...prev]);
      if (status === 'accepted') setContacts((prev) => prev.filter((c) => c.userId !== req.from.userId));
      setActionError('Action impossible. Veuillez réessayer.');
    });
  }

  function removeContact(contact: ContactItem) {
    setActionError('');
    setContacts((prev) => prev.filter((c) => c.userId !== contact.userId));
    setAnnounce(`${contact.name} ne fait plus partie de vos contacts.`);
    api.removeContact(contact.userId).catch(() => {
      setContacts((prev) => (prev.some((c) => c.userId === contact.userId) ? prev : [...prev, contact]));
      setActionError('Retrait impossible. Veuillez réessayer.');
    });
  }

  // Block: the server already deleted the connection in the block transaction, so drop the row.
  function blockContact(contact: ContactItem) {
    setContacts((prev) => prev.filter((c) => c.userId !== contact.userId));
    setAnnounce('Compte bloqué.');
  }

  function withdrawSentRequest(req: ConnectionRequestItem) {
    setActionError('');
    setSentRequests((prev) => prev.filter((r) => r.id !== req.id));
    setAnnounce(`Demande envoyée à ${req.from.name} retirée.`);
    api.withdrawConnectionRequest(req.from.userId).catch(() => {
      setSentRequests((prev) => (prev.some((r) => r.id === req.id) ? prev : [req, ...prev]));
      setActionError('Retrait impossible. Veuillez réessayer.');
    });
  }

  // Reflect a just-sent request in the Envoyées tab live (no reload). `from` carries the addressee
  // for an outgoing request; id comes from the create response so a later withdraw can drop the row.
  function pushSentRequest(
    user: { userId: string; slug: string; name: string; avatarUrl: string | null; role: CreatorRole | null },
    id: string,
  ) {
    setSentRequests((prev) =>
      prev.some((r) => r.from.userId === user.userId)
        ? prev
        : [
            {
              id,
              from: { userId: user.userId, slug: user.slug, name: user.name, avatarUrl: user.avatarUrl, role: user.role },
              context: '',
              createdAt: new Date().toISOString(),
            },
            ...prev,
          ],
    );
  }

  function connectSuggestion(item: MatchSuggestion) {
    setActionError('');
    setSuggestions((prev) => prev.filter((s) => s.userId !== item.userId));
    setAnnounce(`Demande envoyée à ${item.name}.`);
    api
      .sendConnectionRequest(item.userId)
      .then((dto) => pushSentRequest(item, dto.id))
      .catch(() => {
        setSuggestions((prev) => (prev.some((s) => s.userId === item.userId) ? prev : [item, ...prev]));
        setActionError('Demande impossible. Veuillez réessayer.');
      });
  }

  function connectSearchResult(item: PeopleSearchItem) {
    setActionError('');
    setResults((prev) => prev.map((r) => (r.userId === item.userId ? { ...r, connectionState: 'pending_out' } : r)));
    setAnnounce(`Demande envoyée à ${item.name}.`);
    api
      .sendConnectionRequest(item.userId)
      .then((dto) => pushSentRequest(item, dto.id))
      .catch(() => {
        setResults((prev) => prev.map((r) => (r.userId === item.userId ? { ...r, connectionState: 'none' } : r)));
        setActionError('Demande impossible. Veuillez réessayer.');
      });
  }

  if (sessionLoading) {
    return <div aria-busy="true" style={{ minHeight: 300 }} />;
  }

  if (!account) {
    return (
      <div style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ marginBottom: 10 }}>
          Contacts &amp; connexions
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 14, marginBottom: 20 }}>
          Connectez-vous pour retrouver vos contacts et vos demandes de connexion.
        </p>
        <Link href="/connexion?redirect=/contacts" className="ep-btn-primary" style={{ display: 'inline-block', textDecoration: 'none' }}>
          Se connecter
        </Link>
      </div>
    );
  }

  const contactsCount = contacts.length;
  const demandesCount = requests.length;
  // The aside never repeats the list its tab is already showing.
  const asideRequests = tab !== 'demandes' && requestsState === 'ready' ? requests.slice(0, ASIDE_MAX) : [];
  const asideSuggestions = tab !== 'suggestions' && suggestionsState === 'ready' ? suggestions.slice(0, ASIDE_MAX) : [];

  return (
    <div className="ct-page">
      <div role="status" aria-live="polite" className="sr-only">
        {announce}
      </div>

      <div className="ct-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div className="ep-eyebrow">Compte › Contacts</div>
          <h1 className="ep-page-title">Contacts &amp; connexions</h1>
        </div>
        <div style={{ flex: 1 }} />
        <div className="ct-head-actions">
          <button type="button" onClick={() => setInviteOpen(true)} className="ep-btn-compact ep-btn-compact--secondary" style={{ padding: '9px 12px', whiteSpace: 'nowrap' }}>
            Proposer une collab
          </button>
          <label className="ct-search">
            <SearchIcon size={13} />
            <input
              type="search"
              aria-label="Rechercher des personnes"
              placeholder="Chercher quelqu’un"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>
      </div>

      <div role="tablist" aria-label="Contacts et connexions" className="ct-tabs">
        {TABS.map((t, i) => {
          const isActive = tab === t.key;
          const count = t.key === 'contacts' ? contactsCount : t.key === 'demandes' ? demandesCount : 0;
          return (
            <button
              key={t.key}
              role="tab"
              id={`tab-${t.key}`}
              aria-selected={isActive}
              aria-controls={`tabpanel-${t.key}`}
              aria-label={
                t.key === 'contacts'
                  ? `Contacts, ${contactsCount}`
                  : t.key === 'demandes' && demandesCount > 0
                    ? `Demandes, ${demandesCount} en attente`
                    : undefined
              }
              tabIndex={isActive ? 0 : -1}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              onKeyDown={(e) => handleTabKeyDown(e, i)}
              onClick={() => setTab(t.key)}
              type="button"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                background: 'none',
                border: 'none',
                borderBottom: `3px solid ${isActive ? 'var(--red)' : 'transparent'}`,
                padding: '9px 3px',
                fontFamily: 'inherit',
                fontSize: 15,
                fontWeight: 700,
                color: isActive ? 'var(--ink)' : 'var(--muted)',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {t.label}
              {t.key === 'contacts' && (
                <span aria-hidden="true" style={{ fontSize: 10, background: 'var(--ink)', color: 'var(--paper)', borderRadius: 4, padding: '1px 6px' }}>
                  {count}
                </span>
              )}
              {t.key === 'demandes' && count > 0 && (
                <span aria-hidden="true" style={{ fontSize: 10, background: 'var(--red)', color: '#fff', borderRadius: 4, padding: '1px 6px' }}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {(actionError || report.notice) && (
        <p role={actionError ? 'alert' : 'status'} style={{ color: actionError ? 'var(--red-text)' : 'var(--muted)', fontWeight: 700, fontSize: 13, margin: '14px 24px 0' }}>
          {actionError || 'Bientôt disponible'}
        </p>
      )}

      <div className="ct-body">
        <div className="ct-main">
          {/* Scoped search results replace the active panel while a query is live. */}
          {searching ? (
            <section aria-label="Résultats de recherche">
              {searchState === 'loading' && <LoadingList label="Recherche en cours…" rows={2} />}
              {searchState === 'error' && <ErrorPanel message="Recherche impossible." onRetry={() => setDebouncedQuery((q) => `${q} `.trim())} />}
              {searchState === 'ready' &&
                (results.length === 0 ? (
                  <EmptyPanel title="Aucune personne trouvée" hint="Essayez un autre nom, rôle, genre ou région." />
                ) : (
                  <ul className="ct-list">
                    {results.map((item) => (
                      <SearchResultRow
                        key={item.userId}
                        item={item}
                        onConnect={connectSearchResult}
                        onRespond={() => {
                          // Clear the query (and its debounced source) so `searching` flips off and
                          // the Demandes tab actually becomes visible — otherwise the search panel
                          // stays mounted over it and "Répondre" looks like a no-op.
                          setQuery('');
                          setDebouncedQuery('');
                          setTab('demandes');
                        }}
                      />
                    ))}
                  </ul>
                ))}
            </section>
          ) : (
            <>
              <div id="tabpanel-contacts" role="tabpanel" aria-labelledby="tab-contacts" hidden={tab !== 'contacts'}>
                {tab === 'contacts' &&
                  (contactsState === 'loading' ? (
                    <LoadingList label="Chargement de vos contacts…" />
                  ) : contactsState === 'error' ? (
                    <ErrorPanel message="Impossible de charger vos contacts." onRetry={contactsFeed.retry} />
                  ) : contacts.length === 0 ? (
                    <EmptyPanel title="Aucun contact" hint="Ajoutez des personnes depuis la recherche ou les suggestions." />
                  ) : (
                    <>
                      <ul className="ct-list">
                        {contacts.map((c) => (
                          <ContactRow key={c.userId} contact={c} onRemove={removeContact} onBlock={blockContact} onReport={report.trigger} />
                        ))}
                      </ul>
                      <div style={{ padding: '13px 16px', fontSize: 12, fontWeight: 700, color: 'var(--muted2)', textAlign: 'center' }}>
                        {contactsCount} contact{contactsCount > 1 ? 's' : ''}
                      </div>
                    </>
                  ))}
              </div>

              <div id="tabpanel-demandes" role="tabpanel" aria-labelledby="tab-demandes" hidden={tab !== 'demandes'}>
                {tab === 'demandes' &&
                  (requestsState === 'loading' ? (
                    <LoadingList label="Chargement des demandes…" />
                  ) : requestsState === 'error' ? (
                    <ErrorPanel message="Impossible de charger les demandes." onRetry={requestsFeed.retry} />
                  ) : requests.length === 0 ? (
                    <EmptyPanel title="Aucune demande" hint="Les demandes de connexion reçues apparaîtront ici." />
                  ) : (
                    <ul className="ct-list">
                      {requests.map((r) => (
                        <RequestRow key={r.id} req={r} onDecide={decideRequest} />
                      ))}
                    </ul>
                  ))}
              </div>

              <div id="tabpanel-envoyees" role="tabpanel" aria-labelledby="tab-envoyees" hidden={tab !== 'envoyees'}>
                {tab === 'envoyees' &&
                  (sentState === 'loading' ? (
                    <LoadingList label="Chargement des demandes envoyées…" />
                  ) : sentState === 'error' ? (
                    <ErrorPanel message="Impossible de charger les demandes envoyées." onRetry={sentFeed.retry} />
                  ) : sentRequests.length === 0 ? (
                    <EmptyPanel title="Aucune demande envoyée" hint="Les demandes de connexion que vous envoyez apparaîtront ici en attendant une réponse." />
                  ) : (
                    <ul className="ct-list">
                      {sentRequests.map((r) => (
                        <SentRequestRow key={r.id} req={r} onWithdraw={withdrawSentRequest} />
                      ))}
                    </ul>
                  ))}
              </div>

              <div id="tabpanel-suggestions" role="tabpanel" aria-labelledby="tab-suggestions" hidden={tab !== 'suggestions'}>
                {tab === 'suggestions' &&
                  (suggestionsState === 'loading' ? (
                    <LoadingList label="Chargement des suggestions…" />
                  ) : suggestionsState === 'error' ? (
                    <ErrorPanel message="Impossible de charger les suggestions." onRetry={suggestionsFeed.retry} />
                  ) : suggestions.length === 0 ? (
                    <EmptyPanel
                      title="Aucune suggestion"
                      hint={incompleteProfile ? 'Complétez votre profil pour recevoir des suggestions.' : 'Revenez bientôt pour de nouvelles suggestions.'}
                    />
                  ) : (
                    <ul className="ct-list">
                      {suggestions.map((s) => (
                        <SuggestionRow key={s.userId} item={s} onConnect={connectSuggestion} />
                      ))}
                    </ul>
                  ))}
              </div>
            </>
          )}
        </div>

        {(asideRequests.length > 0 || asideSuggestions.length > 0) && (
          <aside className="ct-aside">
            {asideRequests.length > 0 && (
              <div style={{ ...asideCard, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={asideEyebrow}>
                  <Parts lead items={['Demandes reçues', demandesCount]} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 13, fontSize: 12 }}>
                  {asideRequests.map((r) => (
                    <div key={r.id} style={{ display: 'flex', flexDirection: 'column', gap: 7, borderBottom: '1px solid var(--line)', paddingBottom: 12 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        <Avatar url={r.from.avatarUrl} size={30} />
                        <span style={{ minWidth: 0 }}>
                          <Link href={`/${r.from.slug}`} style={{ display: 'block', fontSize: 12, fontWeight: 700, color: 'var(--ink)', textDecoration: 'none' }}>
                            {r.from.name}
                          </Link>
                          {r.from.role && <span style={meta}>{ROLE_LABEL[r.from.role]}</span>}
                        </span>
                      </div>
                      {r.context && <span style={{ fontSize: 11, color: 'var(--muted)' }}>{r.context}</span>}
                      <div style={{ display: 'flex', gap: 6 }}>
                        <DecideButtons req={r} onDecide={decideRequest} style={asideBtn} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {asideSuggestions.length > 0 && (
              <div style={{ ...asideCard, display: 'flex', flexDirection: 'column', gap: 11 }}>
                <div style={asideEyebrow}>Suggestions</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 11, fontSize: 12 }}>
                  {asideSuggestions.map((s) => (
                    <div key={s.userId} style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                      <Avatar url={s.avatarUrl} size={30} />
                      <span style={{ minWidth: 0, flex: 1 }}>
                        <Link href={`/${s.slug}`} style={{ display: 'block', fontSize: 12, fontWeight: 700, color: 'var(--ink)', textDecoration: 'none' }}>
                          {s.name}
                        </Link>
                        <span style={meta}>{s.reason}</span>
                      </span>
                      <ConnectButton name={s.name} onClick={() => connectSuggestion(s)} style={{ fontSize: 11, padding: '6px 10px', flex: 'none' }} />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}
      </div>

      {inviteOpen && <InviteModal onClose={() => setInviteOpen(false)} />}
    </div>
  );
}
