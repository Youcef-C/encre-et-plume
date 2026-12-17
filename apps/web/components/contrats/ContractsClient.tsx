'use client';

// PE-4 — the contract tracker, one component for both parties. Editor side (/espace-editeur/contrats):
// the old prototype's « Contrats proposés, suivi de vos propositions » tab (the redesign draws none), on the
// Espace édition head + card patterns. Talent side (/contrats): « Mes contrats », the proposals addressed
// to the signed-in account. Each row shows the terms, a text status badge and the append-only history
// (who, when). The buttons are exactly the moves CONTRACT_TRANSITIONS allows this side; signing and
// declining are irreversible, so they take a confirmation step; the talent may sign a fresh proposal without
// negotiating first (owner 2026-12-15). CS-11: a contract that binds a shared title shows
// the title, its group's rights base and every rights-holder's signature (former co-authors included); a co-author
// signs or refuses, never negotiates.
import { useState } from 'react';
import Link from 'next/link';
import {
  CONTRACT_STATUS_LABEL,
  CONTRACT_TRANSITIONS,
  CONTRACT_TYPE_LABEL,
  CONTRACT_VOID_LABEL,
  RIGHTS_OWNERSHIP_LABEL,
  type ContractDto,
  type ContractEventDto,
  type ContractSide,
  type ContractStatus,
  type ContractsResponse,
} from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useSession } from '../../lib/session';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { formatEuros } from '../../lib/work';
import StatusBadge from '../candidatures/StatusBadge';
import { dotAvatar } from '../oeuvre/Sidebar';
import Parts from '../Parts';
import { CheckIcon } from '../icons';
import '../espace-editeur/espace-editeur.css';

type Move = { label: string; cls: string; confirm?: { label: string; cls: string; note?: string } };

const MOVES: Record<ContractSide, Partial<Record<ContractStatus, Move>>> = {
  editor: {
    negotiation: { label: 'Passer en négociation', cls: 'ep-btn-secondary' },
    declined: { label: 'Retirer la proposition', cls: 'ep-btn-danger-outline', confirm: { label: 'Confirmer le retrait', cls: 'ep-btn-danger' } },
  },
  talent: {
    negotiation: { label: 'Négocier', cls: 'ep-btn-secondary' },
    signed: {
      label: 'Signer',
      cls: 'ep-btn-success',
      confirm: { label: 'Confirmer la signature', cls: 'ep-btn-success', note: 'En signant, vous acceptez les termes ci-dessus.' },
    },
    declined: { label: 'Refuser', cls: 'ep-btn-danger-outline', confirm: { label: 'Confirmer le refus', cls: 'ep-btn-danger' } },
  },
};

const btn = { fontSize: 12, padding: '8px 12px' } as const;
const date = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });

function ContractRow({ c, side, viewerId, onMoved }: { c: ContractDto; side: ContractSide; viewerId: string | null; onMoved: (c: ContractDto) => void }) {
  const [confirming, setConfirming] = useState<ContractStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // CS-11: on the talent side the viewer may be a co-author of the bound title rather than the addressee.
  const coauthor = side === 'talent' && viewerId !== c.talent.id;
  const signedByMe = c.cosigners.some((x) => x.party.id === viewerId && x.signedAt);
  // Every rights-holder still required has signed, yet it is open (an erased account left the set): any of them
  // signs again to complete it, the server re-reads the set under its lock. An erased part is never waited for.
  const live = c.cosigners.filter((x) => !x.erased);
  const allSigned = live.length > 0 && live.every((x) => x.signedAt);
  const moves = (Object.entries(CONTRACT_TRANSITIONS[c.status]) as [ContractStatus, readonly ContractSide[]][])
    .filter(([to, who]) => who.includes(side) && !(coauthor && to === 'negotiation') && !(signedByMe && to === 'signed' && !allSigned))
    .map(([to]) => [to, MOVES[side][to]!] as const);
  const who = (h: ContractEventDto) =>
    h.side === 'editor' ? c.houseName : (c.cosigners.find((x) => x.party.id === h.actorId)?.party.name ?? c.talent.name);
  // CS-11: the platform's act (a void) says why, never « par » someone.
  const line = (h: ContractEventDto) =>
    h.side === 'system'
      ? `${CONTRACT_VOID_LABEL[h.reason ?? ''] ?? CONTRACT_STATUS_LABEL[h.status]}, le ${date(h.at)}`
      : `${h.status === 'declined' && h.side === 'editor' ? 'Retirée' : CONTRACT_STATUS_LABEL[h.status]} le ${date(h.at)} par ${who(h)}`;

  async function move(to: ContractStatus) {
    setBusy(true);
    setError(null);
    try {
      onMoved(await (side === 'editor' ? api.moveEditorContract(c.id, to) : api.moveMyContract(c.id, to)));
      setConfirming(null);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const pending = confirming ? MOVES[side][confirming]!.confirm! : null;
  return (
    <li style={{ padding: '14px 16px', borderBottom: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        {side === 'editor' ? (
          <>
            <span aria-hidden="true" style={dotAvatar(36, c.talent.avatar)} />
            {c.talent.slug ? (
              <Link href={`/${c.talent.slug}`} style={{ fontSize: 14, fontWeight: 700, color: 'inherit' }}>
                {c.talent.name}
              </Link>
            ) : (
              <b style={{ fontSize: 14 }}>{c.talent.name}</b>
            )}
          </>
        ) : (
          <span style={{ fontSize: 14 }}>
            <Parts lead items={[c.houseName, c.editor.name]} />
          </span>
        )}
        <span style={{ flex: 1 }} />
        <StatusBadge status={c.status} />
      </div>
      <div style={{ fontSize: 13 }}>
        <Parts lead items={[CONTRACT_TYPE_LABEL[c.terms.contractType], c.terms.scope]} />
      </div>
      <div style={{ fontSize: 12 }}>
        <Parts
          peers
          items={[
            c.terms.amountCents !== null && (
              <>
                Montant garanti <b>{formatEuros(c.terms.amountCents)} €</b>
              </>
            ),
            c.terms.royaltyPct !== null && (
              <>
                Droits d&apos;auteur <b>{c.terms.royaltyPct.toLocaleString('fr-FR')} %</b>
              </>
            ),
          ]}
        />
      </div>
      {c.work && (
        <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span>
            Œuvre :{' '}
            <Link href={`/oeuvre/${c.work.slug}`} style={{ fontWeight: 700, color: 'inherit' }}>
              {c.work.title}
            </Link>
          </span>
          <span style={{ color: 'var(--muted)' }}>
            Droits &amp; licence :{' '}
            {c.work.rights
              ? `${RIGHTS_OWNERSHIP_LABEL[c.work.rights.ownershipModel]}${c.work.rights.soleOwnerName ? ` (${c.work.rights.soleOwnerName})` : ''}, ${c.work.rights.complete ? 'accord complet' : 'accord en cours'} (version ${c.work.rights.version})`
              : 'aucun accord enregistré par le groupe'}
          </span>
        </div>
      )}
      {c.cosigners.length > 0 && (
        <ul aria-label="Signatures" style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: 12, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {c.cosigners.map((x) => (
            <li key={x.party.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {x.signedAt && <CheckIcon size={11} aria-hidden="true" />}
              <span>
                <b>{x.party.name}</b>
                {x.former && <span style={{ color: 'var(--muted2)' }}> (a quitté le groupe)</span>}
                {/* CS-11 (owner 2026-12-15): a deleted account keeps its part, never asked to sign. */}
                <span style={{ color: x.signedAt || x.erased ? 'var(--muted)' : 'var(--red-text)' }}>
                  {' '}: {x.signedAt ? `signé le ${date(x.signedAt)}` : x.erased ? 'part détenue par un compte supprimé' : 'signature en attente'}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {c.terms.message && <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--muted)', whiteSpace: 'pre-line' }}>{c.terms.message}</p>}
      <ol aria-label="Historique" style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: 11, color: 'var(--muted)', display: 'flex', flexDirection: 'column', gap: 2 }}>
        {c.history.map((h, i) => (
          <li key={i}>
            {line(h)}
          </li>
        ))}
      </ol>
      {signedByMe && (c.status === 'proposed' || c.status === 'negotiation') && !allSigned && (
        <p style={{ margin: 0, fontSize: 12, fontWeight: 700 }}>Vous avez signé : en attente des autres titulaires des droits.</p>
      )}
      {moves.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {pending ? (
            <>
              {pending.note && <span style={{ fontSize: 12, fontWeight: 700 }}>{pending.note}</span>}
              <button type="button" className={`${pending.cls} ed-tap`} style={btn} disabled={busy} onClick={() => void move(confirming!)}>
                {pending.label}
              </button>
              <button type="button" className="ep-btn-secondary ed-tap" style={btn} disabled={busy} onClick={() => setConfirming(null)}>
                Annuler
              </button>
            </>
          ) : (
            moves.map(([to, m]) => (
              <button
                key={to}
                type="button"
                className={`${m.cls} ed-tap`}
                style={btn}
                disabled={busy}
                onClick={() => (m.confirm ? setConfirming(to) : void move(to))}
              >
                {m.label}
              </button>
            ))
          )}
        </div>
      )}
      {error && (
        <p role="alert" style={{ margin: 0, fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
          {error}
        </p>
      )}
    </li>
  );
}

export default function ContractsClient({ side }: { side: ContractSide }) {
  const { account, loading } = useSession();
  const [page, setPage] = useState(1);
  // The editor side sits behind EditorGate; the talent side needs a session of its own.
  const signedOut = side === 'talent' && !account;
  const feed = useFetchState<ContractsResponse | null>(
    () => (side === 'editor' ? api.getEditorContracts(page) : account ? api.getMyContracts(page) : Promise.resolve(null)),
    [side, page, account?.id],
  );
  const [data, setData] = useOverride(feed.data);
  const isEditor = side === 'editor';
  const lastPage = Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? 1)));
  const replace = (c: ContractDto) => setData((d) => (d ? { ...d, items: d.items.map((x) => (x.id === c.id ? c : x)) } : d));

  if (side === 'talent' && loading) return <div aria-busy="true" style={{ minHeight: 300 }} />;
  if (signedOut) {
    return (
      <div style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ marginBottom: 10 }}>
          Mes contrats
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15, marginBottom: 20 }}>Connectez-vous pour retrouver vos propositions de contrat.</p>
        <Link href="/connexion?redirect=/contrats" className="ep-btn-primary" style={{ display: 'inline-block', fontSize: 13, padding: '10px 20px', textDecoration: 'none' }}>
          Se connecter
        </Link>
      </div>
    );
  }

  return (
    <div className="ed-root" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <div className="ed-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
          {isEditor && (
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '.09em', textTransform: 'uppercase', color: 'var(--red-text)' }}>
              <Link href="/espace-editeur" style={{ color: 'inherit' }}>
                Espace édition
              </Link>
            </div>
          )}
          {isEditor ? <h2 className="ed-title">Contrats proposés</h2> : <h1 className="ed-title">Mes contrats</h1>}
          <p style={{ fontSize: 15, color: 'var(--muted)', fontWeight: 500, margin: 0 }}>
            {isEditor ? 'Le suivi de vos propositions.' : "Les propositions de contrat reçues des maisons d'édition."}
          </p>
        </div>
        {isEditor && (
          <Link
            href="/espace-editeur/talents"
            className="ep-btn-secondary ed-tap"
            style={{ fontSize: 12, padding: '9px 13px', display: 'inline-flex', alignItems: 'center' }}
          >
            Radar de talents
          </Link>
        )}
      </div>

      <div className="ed-body">
        <section className="ep-card ed-main" aria-labelledby="ct-title" style={{ overflow: 'hidden', gap: 0 }}>
          <div style={{ padding: '13px 16px', borderBottom: '2px solid var(--ink)' }}>
            <h2 id="ct-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 15, textTransform: 'uppercase', margin: 0 }}>
              Propositions
            </h2>
          </div>

          {feed.state === 'loading' && !data && (
            <p role="status" style={{ margin: 0, padding: '30px 16px', fontSize: 13, color: 'var(--muted2)' }}>
              Chargement…
            </p>
          )}
          {feed.state === 'error' && (
            <div role="alert" style={{ padding: '30px 16px', textAlign: 'center' }}>
              <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>Impossible de charger les contrats.</p>
              <button type="button" onClick={feed.retry} className="ep-btn-primary">
                Réessayer
              </button>
            </div>
          )}
          {feed.state === 'ready' && data && data.items.length === 0 && (
            <p style={{ color: 'var(--muted)', fontSize: 14, padding: '30px 16px', margin: 0 }}>
              {isEditor
                ? "Aucune proposition pour l'instant. Proposez un contrat depuis le radar de talents."
                : "Aucune proposition pour l'instant."}
            </p>
          )}
          {feed.state !== 'error' && data && data.items.length > 0 && (
            <>
              <ul aria-label="Propositions de contrat" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {data.items.map((c) => (
                  <ContractRow key={c.id} c={c} side={side} viewerId={account?.id ?? null} onMoved={replace} />
                ))}
              </ul>
              {lastPage > 1 && (
                <nav aria-label="Pagination" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 12, fontSize: 12 }}>
                  <button type="button" className="ep-btn-secondary ed-tap" disabled={page <= 1} onClick={() => setPage(page - 1)} style={{ padding: '7px 12px' }}>
                    Précédent
                  </button>
                  <span aria-live="polite">
                    Page {page} sur {lastPage}
                  </span>
                  <button type="button" className="ep-btn-secondary ed-tap" disabled={page >= lastPage} onClick={() => setPage(page + 1)} style={{ padding: '7px 12px' }}>
                    Suivant
                  </button>
                </nav>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
