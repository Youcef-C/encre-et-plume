'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import type { QueueHealthResponse } from '@encre-et-plume/shared';
import { useSession } from '../../../lib/session';
import { getQueueHealth } from '../../../lib/api';
import Parts from '../../../components/Parts';

type State =
  | { status: 'loading' }
  | { status: 'unauthorized' }
  | { status: 'error' }
  | { status: 'loaded'; data: QueueHealthResponse };

export default function QueuesPage() {
  const { account, loading: sessionLoading } = useSession();
  const [state, setState] = useState<State>({ status: 'loading' });

  const isAdmin = account?.role === 'admin';

  useEffect(() => {
    if (sessionLoading) return;
    if (!account || !isAdmin) {
      setState({ status: 'unauthorized' });
      return;
    }
    setState({ status: 'loading' });
    getQueueHealth()
      .then((data) => setState({ status: 'loaded', data }))
      .catch((err: { statusCode?: number }) => {
        if (err?.statusCode === 401 || err?.statusCode === 403) {
          setState({ status: 'unauthorized' });
        } else {
          setState({ status: 'error' });
        }
      });
  }, [account, isAdmin, sessionLoading]);

  if (sessionLoading || state.status === 'loading') {
    return (
      <section style={sectionStyle}>
        <p style={{ color: 'var(--muted)', fontWeight: 500 }}>Chargement…</p>
      </section>
    );
  }

  if (state.status === 'unauthorized') {
    return (
      <section style={sectionStyle}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700 }}>
          Accès réservé à l&apos;administration.
        </p>
      </section>
    );
  }

  if (state.status === 'error') {
    return (
      <section style={sectionStyle}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700 }}>
          Impossible de charger les files d&apos;attente.
        </p>
      </section>
    );
  }

  const { data } = state;

  return (
    <section style={sectionStyle}>
      <div className="ep-eyebrow" style={{ marginBottom: 6 }}>
        Administration
      </div>

      <h1 className="ep-page-title" style={{ marginBottom: 8 }}>
        <Parts items={["Files d'attente", 'santé']} />
      </h1>

      <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 32 }}>
        Généré le{' '}
        {new Date(data.generatedAt).toLocaleString('fr-FR', {
          dateStyle: 'medium',
          timeStyle: 'short',
        })}
      </p>

      {/* Table — horizontal scroll on narrow viewports, no page overflow */}
      <div className="ep-card" style={{ overflowX: 'auto' }}>
        <table
          aria-label="Files d'attente"
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontSize: 13,
          }}
        >
          <thead>
            <tr style={{ borderBottom: '2px solid var(--ink)' }}>
              <th scope="col" style={thStyle}>
                File
              </th>
              <th scope="col" style={{ ...thStyle, textAlign: 'right' }}>
                En attente
              </th>
              <th scope="col" style={{ ...thStyle, textAlign: 'right' }}>
                Actif
              </th>
              <th scope="col" style={{ ...thStyle, textAlign: 'right' }}>
                Terminé
              </th>
              <th scope="col" style={{ ...thStyle, textAlign: 'right' }}>
                Échoué
              </th>
              <th scope="col" style={{ ...thStyle, textAlign: 'right' }}>
                Différé
              </th>
            </tr>
          </thead>
          <tbody>
            {data.queues.map((q, i) => (
              <tr
                key={q.name}
                style={{
                  borderBottom:
                    i < data.queues.length - 1 ? '1px solid var(--line)' : 'none',
                }}
              >
                <td style={tdStyle}>{q.name}</td>
                <td style={numTdStyle}>{q.waiting}</td>
                <td style={numTdStyle}>{q.active}</td>
                <td style={numTdStyle}>{q.completed}</td>
                <td
                  style={{
                    ...numTdStyle,
                    color: q.failed > 0 ? 'var(--red-text)' : undefined,
                    fontWeight: q.failed > 0 ? 700 : undefined,
                  }}
                >
                  {q.failed}
                </td>
                <td style={numTdStyle}>{q.delayed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Dead-letter — highlighted separately, not color-only (label + value) */}
      <div
        role="status"
        aria-label={`Lettres mortes (dead-letter) : ${data.deadLetter}`}
        className="ep-card"
        style={{
          marginTop: 24,
          background: data.deadLetter > 0 ? 'var(--red-soft)' : 'var(--surface)',
          padding: '16px 20px',
          display: 'flex',
          alignItems: 'center',
          gap: 16,
        }}
      >
        <span
          aria-hidden="true"
          style={{
            fontFamily: 'var(--font-display)',
            fontSize: 'clamp(28px, 4vw, 40px)',
            lineHeight: 1,
          }}
        >
          {data.deadLetter}
        </span>
        <div>
          <div
            style={{
              fontWeight: 700,
              fontSize: 13,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
            }}
          >
            Lettres mortes (dead-letter)
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
            {data.deadLetter === 0
              ? 'Aucune. Toutes les files sont saines.'
              : 'Echecs permanents : intervention requise.'}
          </div>
        </div>
      </div>
    </section>
  );
}

const sectionStyle: CSSProperties = {
  padding: '60px 28px',
  maxWidth: 900,
  margin: '0 auto',
};

const thStyle: CSSProperties = {
  padding: '10px 14px',
  textAlign: 'left',
  fontWeight: 700,
  fontSize: 10,
  textTransform: 'uppercase',
  letterSpacing: '0.14em',
  color: 'var(--muted2)',
  whiteSpace: 'nowrap',
};

// Queue names are identifiers: mono, the counts stay in the body face (tabular figures).
const tdStyle: CSSProperties = {
  padding: '10px 14px',
  whiteSpace: 'nowrap',
  fontFamily: 'var(--font-mono, monospace)',
};

const numTdStyle: CSSProperties = {
  padding: '10px 14px',
  textAlign: 'right',
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums',
};
