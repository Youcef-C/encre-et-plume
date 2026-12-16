'use client';

// AD-11 « Surveillance des messages » (admin + maintainer; the API re-checks the role from the DB and logs every
// read before serving it). Not drawn in the redesign: the console's flat card + list idiom (AD-10's picker).
// Reached by person (the name search, the AD-6 user row, a profile report) or for the public salon; never a
// browse-all list of private conversations. Read-only: no composer anywhere. Every read states its purpose (RGPD
// art. 5.2): a motive from a fixed list, plus the report id when entered from one; both travel in the URL.
import { useState } from 'react';
import Link from 'next/link';
import {
  OVERSIGHT_MOTIVES,
  OVERSIGHT_MOTIVE_LABEL,
  OVERSIGHT_TYPE_LABEL,
  CONVERSATION_TYPES,
  type OversightConversationItem,
  type OversightConversationsResponse,
  type OversightMotive,
  type OversightPurpose,
} from '@encre-et-plume/shared';
import { getOversightSalon, getOversightThread } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import { fmtDateTime } from '../../lib/sanctions';
import Parts from '../Parts';
import OnBrandSelect from '../form/OnBrandSelect';
import MessageQuote from '../messaging/MessageQuote';
import ShareCardLink from '../messaging/ShareCardLink';
import { PersonSearch } from './ActionLogAdmin';
import AdminTable, { type AdminColumn, type AdminFilter } from './table/AdminTable';

const heading = { fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase', margin: '22px 0 8px' } as const;
const muted = { color: 'var(--muted)', margin: 0 } as const;
const backLink = { minHeight: 44, display: 'inline-flex', alignItems: 'center' } as const;
const plural = (n: number, one: string, many: string) => (
  <>
    <b>{n}</b> {n > 1 ? many : one}
  </>
);

/** The group's or salon's name, else who is in it. */
const titleOf = (c: OversightConversationItem) => c.name || c.participants.map((p) => p.displayName).join(', ') || OVERSIGHT_TYPE_LABEL[c.type];
// A malformed id is a 400: it is not found either, and retrying cannot change that.
const notFound = (e: unknown) => [400, 404].includes((e as { statusCode?: number } | null)?.statusCode ?? 0);

/** `?motif=…&signalement=…`: the purpose a link carries to the next read. */
const purposeQs = (p: OversightPurpose) => `?${new URLSearchParams({ motif: p.motive, ...(p.reportId ? { signalement: p.reportId } : {}) })}`;
/** A motive read from the URL, if it is one of the list. */
export const asMotive = (v: unknown): OversightMotive | undefined => (OVERSIGHT_MOTIVES.includes(v as OversightMotive) ? (v as OversightMotive) : undefined);

function MotiveGate({ onChoose }: { onChoose: (m: OversightMotive) => void }) {
  return (
    <div className="ep-card" style={{ padding: 17, maxWidth: 560 }}>
      <p style={{ fontWeight: 700, margin: '0 0 4px' }}>Motif de la consultation</p>
      <p style={{ ...muted, fontSize: 13, marginBottom: 12 }}>
        Une conversation n&apos;est lue que pour traiter un signalement, une question de sécurité des personnes ou une obligation légale. Le motif est enregistré avec chaque consultation.
      </p>
      <OnBrandSelect aria-label="Motif de la consultation" value="" onChange={(e) => asMotive(e.target.value) && onChoose(e.target.value as OversightMotive)} style={{ minHeight: 44, minWidth: 260 }}>
        <option value="">Choisir un motif</option>
        {OVERSIGHT_MOTIVES.map((m) => (
          <option key={m} value={m}>
            {OVERSIGHT_MOTIVE_LABEL[m]}
          </option>
        ))}
      </OnBrandSelect>
    </div>
  );
}


function Skeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="ep-skeleton-delayed ep-card" style={{ overflow: 'hidden' }}>
      {[1, 2, 3].map((i) => (
        <div key={i} aria-hidden="true" style={{ height: 64, borderBottom: '1px solid var(--line)', background: 'var(--surface2)', opacity: 0.5 + i * 0.1 }} />
      ))}
    </div>
  );
}

function Failed({ text, retry }: { text: string; retry: () => void }) {
  return (
    <div className="ep-card" role="alert" style={{ padding: 17 }}>
      <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>{text}</p>
      <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
        Réessayer
      </button>
    </div>
  );
}

function ConversationRow({ c, query = '' }: { c: OversightConversationItem; query?: string }) {
  return (
    <li style={{ borderBottom: '1px solid var(--line)' }}>
      <Link href={`/admin/messages/${c.id}${query}`} style={{ display: 'grid', gap: 3, minHeight: 44, padding: '10px 14px', color: 'inherit', textDecoration: 'none', overflowWrap: 'anywhere' }}>
        <Parts items={[titleOf(c), OVERSIGHT_TYPE_LABEL[c.type], c.project ? `Projet : ${c.project.title}` : null]} />
        <span style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 14px', fontSize: 12 }}>
          <Parts peers items={[plural(c.messageCount, 'message', 'messages'), plural(c.participantCount, 'membre', 'membres')]} />
          <span style={{ color: 'var(--muted2)' }}>
            Dernière activité le <time dateTime={c.lastMessageAt}>{fmtDateTime(c.lastMessageAt)}</time>
          </span>
        </span>
      </Link>
    </li>
  );
}

/** /admin/messages: the public salon, then a search by person. */
export function MessageOversight() {
  const { state, data, retry } = useFetchState(() => getOversightSalon(), []);
  return (
    <section aria-labelledby="oversight-title">
      <h2 id="oversight-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 8 }}>
        Surveillance des messages
      </h2>
      <p style={muted}>Lecture seule. Chaque consultation est enregistrée dans le journal d&apos;activité.</p>

      <h3 style={heading}>Le Comptoir</h3>
      {state === 'error' ? (
        <Failed text="Impossible de charger le salon." retry={retry} />
      ) : !data ? (
        <Skeleton label="Chargement du salon" />
      ) : data.items.length === 0 ? (
        <p style={muted}>Aucune conversation.</p>
      ) : (
        <ul className="ep-card" aria-label="Salon public" style={{ listStyle: 'none', margin: 0, padding: 0, maxWidth: 560 }}>
          {data.items.map((c) => (
            <ConversationRow key={c.id} c={c} />
          ))}
        </ul>
      )}

      <h3 style={heading}>Conversations d&apos;une personne</h3>
      <PersonSearch id="oversight-search" hrefOf={(p) => `/admin/messages/personne/${p.id}`} />
    </section>
  );
}

/** /admin/messages/personne/[id]: every conversation the person takes part in, newest activity first. */
export function PersonConversations({ id, motive, reportId }: { id: string; motive?: OversightMotive; reportId?: string }) {
  const [chosen, setChosen] = useState(motive);
  if (chosen) return <PersonConversationList id={id} purpose={{ motive: chosen, ...(reportId ? { reportId } : {}) }} />;
  return (
    <section aria-labelledby="oversight-title">
      <h2 id="oversight-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Conversations
      </h2>
      <MotiveGate onChoose={setChosen} />
    </section>
  );
}

const CONVERSATION_FILTERS: AdminFilter[] = [{ key: 'type', label: 'Type', kind: 'multi', options: CONVERSATION_TYPES.map((v) => ({ value: v, label: OVERSIGHT_TYPE_LABEL[v] })) },
  { key: 'created', label: 'Création', kind: 'daterange' },
];

// Every read of the list states its purpose: `fixed` sends the person and the motive, `ignoreKeys` keeps the URL's
// `motif` / `signalement` (the links' own names for them) out of the table's filters.
function PersonConversationList({ id, purpose }: { id: string; purpose: OversightPurpose }) {
  const [person, setPerson] = useState<OversightConversationsResponse['person']>(null);
  const query = purposeQs(purpose);
  const columns: AdminColumn<OversightConversationItem>[] = [
    { key: 'title', label: 'Conversation', render: (c) => <Parts items={[titleOf(c), c.project ? `Projet : ${c.project.title}` : null]} /> },
    { key: 'type', label: 'Type', sortable: true, render: (c) => OVERSIGHT_TYPE_LABEL[c.type] },
    { key: 'messageCount', label: 'Messages', render: (c) => c.messageCount },
    { key: 'participantCount', label: 'Membres', render: (c) => c.participantCount },
    { key: 'createdAt', label: 'Créée le', sortable: true, render: (c) => fmtDateTime(c.createdAt) },
    { key: 'lastMessageAt', label: 'Dernière activité', sortable: true, render: (c) => <time dateTime={c.lastMessageAt}>{fmtDateTime(c.lastMessageAt)}</time> },
  ];
  return (
    <section aria-labelledby="oversight-title">
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
        <h2 id="oversight-title" className="ep-page-title" style={{ fontSize: 28, margin: 0 }}>
          {person ? `Conversations de ${person.displayName}` : 'Conversations'}
        </h2>
        <Link href="/admin/messages" style={backLink}>
          Changer de personne
        </Link>
      </div>
      <p style={{ ...muted, fontSize: 13, marginBottom: 12 }}>{`Motif : ${OVERSIGHT_MOTIVE_LABEL[purpose.motive]}`}</p>
      <AdminTable<OversightConversationItem>
        key={id}
        path="/admin/conversations"
        title="Conversations"
        countLabel={(n) => (n === 1 ? '1 conversation' : `${n} conversations`)}
        columns={columns}
        filters={CONVERSATION_FILTERS}
        searchPlaceholder="Rechercher une conversation"
        empty="Aucune conversation."
        canExport
        rowHref={(c) => `/admin/messages/${c.id}${query}`}
        fixed={{ participantId: id, motive: purpose.motive, ...(purpose.reportId ? { reportId: purpose.reportId } : {}) }}
        ignoreKeys={['motif', 'signalement']}
        onLoaded={(r) => setPerson((r as OversightConversationsResponse).person)}
        notFound="Ce compte n'existe pas ou a été supprimé."
      />
    </section>
  );
}

/** /admin/messages/[id]: the read-only thread. Page 1 is the most recent slice, each page oldest first. */
export function OversightThread({ id, motive, reportId }: { id: string; motive?: OversightMotive; reportId?: string }) {
  const [chosen, setChosen] = useState(motive);
  if (chosen) return <ThreadView id={id} purpose={{ motive: chosen, ...(reportId ? { reportId } : {}) }} />;
  return (
    <section aria-labelledby="oversight-title">
      <Link href="/admin/messages" style={backLink}>
        Surveillance des messages
      </Link>
      <h2 id="oversight-title" className="ep-page-title" style={{ fontSize: 28, margin: '4px 0 14px' }}>
        Conversation
      </h2>
      <MotiveGate onChoose={setChosen} />
    </section>
  );
}

function ThreadView({ id, purpose }: { id: string; purpose: OversightPurpose }) {
  const [page, setPage] = useState(1);
  const { state, data, error, retry } = useFetchState(() => getOversightThread(id, page, purpose), [id, page]);
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const c = data?.conversation;
  return (
    <section aria-labelledby="oversight-title">
      <Link href="/admin/messages" style={backLink}>
        Surveillance des messages
      </Link>
      <h2 id="oversight-title" className="ep-page-title" style={{ fontSize: 28, margin: '4px 0 6px', overflowWrap: 'anywhere' }}>
        {c ? titleOf(c) : 'Conversation'}
      </h2>
      {c && (
        <p style={{ ...muted, display: 'flex', flexWrap: 'wrap', gap: '2px 14px', fontSize: 13, marginBottom: 12 }}>
          <Parts items={[OVERSIGHT_TYPE_LABEL[c.type], c.project ? `Projet : ${c.project.title}` : null]} />
          <Parts peers items={[plural(c.messageCount, 'message', 'messages'), plural(c.participantCount, 'membre', 'membres')]} />
        </p>
      )}
      <p role="note" className="ep-card" style={{ margin: '0 0 14px', padding: '10px 14px', border: '1px solid var(--ink)', fontSize: 13 }}>
        <Parts items={['Lecture seule', 'accès modération']} />
        <span style={{ display: 'block', color: 'var(--muted)', marginTop: 2 }}>
          {`Motif : ${OVERSIGHT_MOTIVE_LABEL[purpose.motive]}. Cette consultation est enregistrée dans le journal d'activité avec son motif. Aucun message ne peut être envoyé d'ici.`}
        </span>
      </p>

      {state === 'error' && notFound(error) ? (
        <div className="ep-card" role="alert" style={{ padding: 17 }}>
          <p style={{ fontWeight: 700, margin: 0 }}>Cette conversation n&apos;existe pas.</p>
        </div>
      ) : state === 'error' ? (
        <Failed text="Impossible de charger la conversation." retry={retry} />
      ) : !data ? (
        <Skeleton label="Chargement des messages" />
      ) : (
        <>
          {data.total > data.pageSize && (
            <nav aria-label="Pages de la conversation" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
              <button type="button" className="ep-btn-secondary" disabled={page >= totalPages} onClick={() => setPage(page + 1)} style={{ minHeight: 44, padding: '0 16px' }}>
                Messages plus anciens
              </button>
              <span style={{ fontSize: 13, color: 'var(--muted)' }}>
                Page {data.page} sur {totalPages}
              </span>
              <button type="button" className="ep-btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)} style={{ minHeight: 44, padding: '0 16px' }}>
                Messages plus récents
              </button>
            </nav>
          )}
          <div role="log" aria-label="Messages de la conversation" className="ep-card" style={{ padding: '4px 14px' }}>
            {data.items.length === 0 ? (
              <p style={{ ...muted, padding: '10px 0' }}>Aucun message.</p>
            ) : (
              <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {data.items.map((m) => (
                  <li key={m.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--line)', overflowWrap: 'anywhere' }}>
                    <Parts
                      style={{ fontSize: 13 }}
                      items={[m.senderName, <time key="t" dateTime={m.createdAt}>{fmtDateTime(m.createdAt)}</time>, m.editedAt ? 'modifié' : null]}
                    />
                    {m.removedAt && (
                      // MC-10 × AD-5: the participants read a tombstone; staff keep the original (retention, the sender's appeal).
                      <p style={{ margin: '4px 0 0', fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
                        Retiré par la modération le {fmtDateTime(m.removedAt)}
                      </p>
                    )}
                    {m.replyTo && (
                      <div style={{ maxWidth: 360, marginTop: 4 }}>
                        <MessageQuote reply={m.replyTo} />
                      </div>
                    )}
                    {m.body && <p style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap', fontSize: 14 }}>{m.body}</p>}
                    {m.share && (
                      <div style={{ marginTop: 6 }}>
                        <ShareCardLink share={m.share} />
                      </div>
                    )}
                    {!m.body && !m.share && m.attachments.length === 0 && (
                      // A shared work, illustration or chapter that is no longer public: said so, never an empty line.
                      <p style={{ ...muted, margin: '4px 0 0', fontSize: 13, fontStyle: 'italic' }}>Partage d&apos;un contenu qui n&apos;est plus disponible.</p>
                    )}
                    {m.attachments.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
                        {m.attachments.map((a) =>
                          a.kind === 'image' && a.url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img key={a.mediaId} src={a.url} alt={a.name} style={{ maxWidth: 'min(240px, 100%)', maxHeight: 180, objectFit: 'contain', border: '1px solid var(--line)', borderRadius: 4, display: 'block' }} />
                          ) : a.url ? (
                            <a key={a.mediaId} href={a.url} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, padding: '0 10px', fontSize: 12, fontWeight: 700, border: '1px solid var(--line)', borderRadius: 4 }}>
                              {a.name}
                            </a>
                          ) : (
                            <span key={a.mediaId} style={{ fontSize: 12, color: 'var(--muted)' }}>
                              {`${a.name} (fichier supprimé)`}
                            </span>
                          ),
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </>
      )}
    </section>
  );
}
