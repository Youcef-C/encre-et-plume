'use client';

// AD-11 « Surveillance des messages » (admin + maintainer; the API re-checks the role from the DB and logs every
// read before serving it). Not drawn in the redesign: the console's flat card + list idiom (AD-10's picker).
// Reached by person (the name search, the AD-6 user row, a profile report) or for the public salon; never a
// browse-all list of private conversations. Read-only: no composer anywhere.
import { useState } from 'react';
import Link from 'next/link';
import { OVERSIGHT_TYPE_LABEL, type OversightConversationItem } from '@encre-et-plume/shared';
import { getOversightConversations, getOversightThread } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import { fmtDateTime } from '../../lib/sanctions';
import Parts from '../Parts';
import { PersonSearch } from './ActionLogAdmin';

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
const notFound = (e: unknown) => (e as { statusCode?: number } | null)?.statusCode === 404;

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

function ConversationRow({ c }: { c: OversightConversationItem }) {
  return (
    <li style={{ borderBottom: '1px solid var(--line)' }}>
      <Link href={`/admin/messages/${c.id}`} style={{ display: 'grid', gap: 3, minHeight: 44, padding: '10px 14px', color: 'inherit', textDecoration: 'none', overflowWrap: 'anywhere' }}>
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
  const { state, data, retry } = useFetchState(() => getOversightConversations({ type: 'salon' }), []);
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
export function PersonConversations({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const { state, data, error, retry } = useFetchState(() => getOversightConversations({ participantId: id, page }), [id, page]);
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <section aria-labelledby="oversight-title">
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
        <h2 id="oversight-title" className="ep-page-title" style={{ fontSize: 28, margin: 0 }}>
          {data?.person ? `Conversations de ${data.person.displayName}` : 'Conversations'}
        </h2>
        <Link href="/admin/messages" style={backLink}>
          Changer de personne
        </Link>
      </div>
      {state === 'error' && notFound(error) ? (
        <div className="ep-card" role="alert" style={{ padding: 17 }}>
          <p style={{ fontWeight: 700, margin: 0 }}>Ce compte n&apos;existe pas ou a été supprimé.</p>
        </div>
      ) : state === 'error' ? (
        <Failed text="Impossible de charger les conversations." retry={retry} />
      ) : !data ? (
        <Skeleton label="Chargement des conversations" />
      ) : data.items.length === 0 ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ ...muted, fontWeight: 500 }}>Aucune conversation.</p>
        </div>
      ) : (
        <ul className="ep-card" aria-label="Conversations" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {data.items.map((c) => (
            <ConversationRow key={c.id} c={c} />
          ))}
        </ul>
      )}
      {data && data.total > data.pageSize && (
        <nav aria-label="Pages des conversations" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginTop: 14 }}>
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
    </section>
  );
}

/** /admin/messages/[id]: the read-only thread. Page 1 is the most recent slice, each page oldest first. */
export function OversightThread({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const { state, data, error, retry } = useFetchState(() => getOversightThread(id, page), [id, page]);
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
        <span style={{ display: 'block', color: 'var(--muted)', marginTop: 2 }}>Cette consultation est enregistrée dans le journal d&apos;activité. Aucun message ne peut être envoyé d&apos;ici.</span>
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
                    {m.body && <p style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap', fontSize: 14 }}>{m.body}</p>}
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
