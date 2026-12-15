'use client';

// MC-10 — "Comptes bloqués" settings list. Reads the caller's own /me/blocks; each P14 zebra row shows
// the account (name → profile), « Bloqué / Masqué le 12 août », and an unblock action ("Débloquer"
// for block, "Ne plus masquer" for mute). States: loading / empty / load-error (retry) / per-row
// unblock spinner + error. The drawn « Masquer aussi leurs œuvres » switch has no backing preference
// and is not rendered; the inline list replaces the « Gérer » modal (every block is already listed).
import { useState } from 'react';
import Link from 'next/link';
import type { BlockItem } from '@encre-et-plume/shared';
import { getMyBlocks, deleteBlock } from '../../lib/api';
import { useFetchState, useOverride } from '../../lib/useFetchState';

type State = 'loading' | 'ready' | 'error';

function Row({ item, onUnblocked }: { item: BlockItem; onUnblocked: (userId: string) => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const actionLabel = item.kind === 'mute' ? 'Ne plus masquer' : 'Débloquer';

  async function unblock() {
    if (pending) return;
    setPending(true);
    setError(false);
    try {
      await deleteBlock(item.userId, item.kind);
      onUnblocked(item.userId);
    } catch {
      setError(true);
      setPending(false);
    }
  }

  return (
    <li className="ep-set-row">
      <span className="ep-set-text">
        <Link href={`/${item.slug}`} className="ep-set-title">
          {item.name}
        </Link>
        <span className="ep-set-desc">
          <span>{item.kind === 'mute' ? 'Masqué' : 'Bloqué'}</span> le{' '}
          {new Date(item.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}
        </span>
        {error && (
          <span role="alert" className="ep-set-desc" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
            Impossible de débloquer ce compte. Réessayez.
          </span>
        )}
      </span>
      <span className="ep-set-ctl">
        <button
          type="button"
          onClick={() => void unblock()}
          disabled={pending}
          aria-label={`${actionLabel} ${item.name}`}
          className="ep-btn-compact ep-btn-compact--secondary"
        >
          {pending ? '…' : actionLabel}
        </button>
      </span>
    </li>
  );
}

const NO_BLOCKS: BlockItem[] = [];
const listStyle: React.CSSProperties = { listStyle: 'none', margin: 0, padding: 0 };

export default function BlockedAccounts() {
  // DR-14: the shared hook owns the load; the local unblock edit layers on top.
  const feed = useFetchState(getMyBlocks, []);
  const state: State = feed.state;
  const [items, setItems] = useOverride<BlockItem[]>(feed.data?.items ?? NO_BLOCKS);

  if (state === 'loading') {
    return (
      <ul role="status" aria-label="Chargement des comptes bloqués…" style={listStyle}>
        {[0, 1].map((i) => (
          <li key={i} aria-hidden="true" className="ep-set-skel ep-skeleton-delayed" />
        ))}
      </ul>
    );
  }

  if (state === 'error') {
    return (
      <div role="alert" className="ep-set-row">
        <span className="ep-set-text">
          <b className="ep-set-title" style={{ color: 'var(--red-text)' }}>
            Impossible de charger vos comptes bloqués.
          </b>
        </span>
        <span className="ep-set-ctl">
          <button type="button" onClick={feed.retry} className="ep-btn-compact ep-btn-compact--primary">
            Réessayer
          </button>
        </span>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <p className="ep-set-row ep-set-desc" style={{ fontSize: 12 }}>
        Aucun compte bloqué.
      </p>
    );
  }

  return (
    <ul style={listStyle}>
      {items.map((item) => (
        <Row key={`${item.userId}-${item.kind}`} item={item} onUnblocked={(id) => setItems((prev) => prev.filter((b) => !(b.userId === id && b.kind === item.kind)))} />
      ))}
    </ul>
  );
}
