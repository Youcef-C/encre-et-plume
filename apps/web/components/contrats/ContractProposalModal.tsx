'use client';

// PE-4 — « Proposer un contrat ». The redesign draws no contract modal: this is the old prototype's
// `data-contract-modal` (kicker « Proposition de contrat », the talent's name in Anton, a field body,
// Annuler / Envoyer) on the redesign's dialog shell and tokens. The fields follow the story (scope, type,
// money terms, message); the prototype's « Rémunération (€/mois) » and « Durée » became « Montant garanti »
// and « Droits d'auteur » (the story's advance / royalty terms). Deviation recorded in the PE-4 report.
// CS-11 adds « Œuvre concernée »: an optional public work of the talent the contract binds (every co-author signs).
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  CONTRACT_AMOUNT_MAX_CENTS,
  CONTRACT_MESSAGE_MAX,
  CONTRACT_SCOPE_MAX,
  CONTRACT_TYPES,
  CONTRACT_TYPE_LABEL,
  type ContractType,
  type CreateContractResponse,
} from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useScrollLock } from '../../lib/useScrollLock';
import { useReadOnly } from '../../lib/viewAs';
import OnBrandSelect from '../form/OnBrandSelect';
import { XIcon } from '../icons';
import { bodyStyle, errText, focusTrap, footerBtn, footerStyle, overlayStyle, panelStyle, sectionLabel } from '../appels/modalShell';

const FAILED = "Échec de l'envoi de la proposition.";

/** '' → null; otherwise the number, or NaN when it is not one (French decimal comma and digit grouping accepted). */
const parse = (v: string) => {
  const t = v.replace(/\s/g, '');
  return t === '' ? null : Number(t.replace(',', '.'));
};
const amountError = (n: number | null) =>
  n !== null && !(Number.isInteger(n) && n >= 0 && n * 100 <= CONTRACT_AMOUNT_MAX_CENTS) ? 'Un montant en euros entiers.' : null;
const royaltyError = (n: number | null) =>
  n !== null && !(n >= 0 && n <= 100 && Math.abs(Math.round(n * 100) - n * 100) < 1e-9) ? 'Un taux entre 0 et 100, deux décimales au plus.' : null;

export default function ContractProposalModal({
  talent,
  onClose,
}: {
  talent: { creatorId: string; name: string };
  onClose: () => void;
}) {
  useScrollLock();
  const { lock } = useReadOnly(); // « Voir en tant que »
  const id = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  const [scope, setScope] = useState('');
  const [type, setType] = useState<ContractType>('edition');
  const [amount, setAmount] = useState('');
  const [royalty, setRoyalty] = useState('');
  const [message, setMessage] = useState('');
  const [workId, setWorkId] = useState('');
  const [works, setWorks] = useState<{ id: string; title: string }[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<CreateContractResponse | null>(null);

  useEffect(() => {
    firstRef.current?.focus();
  }, []);

  // CS-11: the talent's public works; none listed (or a failure) leaves the contract on the talent alone.
  useEffect(() => {
    let alive = true;
    api
      .getTalentWorks(talent.creatorId)
      .then((r) => alive && setWorks(r.items))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [talent.creatorId]);

  const euros = parse(amount);
  const pct = parse(royalty);
  const amountErr = amountError(euros);
  const royaltyErr = royaltyError(pct);
  const ready = !!scope.trim() && !amountErr && !royaltyErr && (!!euros || !!pct);

  async function send() {
    if (!ready || pending) return;
    setPending(true);
    setError(null);
    try {
      setSent(
        await api.proposeContract({
          talentId: talent.creatorId,
          terms: {
            scope: scope.trim(),
            contractType: type,
            amountCents: euros === null ? null : euros * 100,
            royaltyPct: pct,
            message: message.trim() || null,
          },
          ...(workId ? { workId } : {}),
        }),
      );
    } catch (e) {
      const reason = apiErrorMessage(e, '');
      setError(reason ? `${FAILED} ${reason}` : FAILED);
      // The disabled send button dropped focus to <body>: keep it in the dialog so Escape still closes it.
      dialogRef.current?.focus();
    } finally {
      setPending(false);
    }
  }

  const field = (fid: string, label: string, err: string | null, input: ReactNode) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      <label htmlFor={fid} style={sectionLabel}>
        {label}
      </label>
      {input}
      {err && (
        <span id={`${fid}-err`} style={{ ...errText, margin: 0 }}>
          {err}
        </span>
      )}
    </div>
  );

  return (
    <div onClick={onClose} style={overlayStyle}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-label={`Proposition de contrat, ${talent.name}`}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            onClose();
            return;
          }
          focusTrap(e, dialogRef);
        }}
        style={panelStyle(460)}
      >
        <div style={{ flex: 'none', padding: '12px 15px', borderBottom: '2px solid var(--ink)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <div
              aria-hidden="true"
              style={{ fontSize: 11, fontWeight: 700, color: 'var(--red-text)', letterSpacing: '.06em', textTransform: 'uppercase' }}
            >
              Proposition de contrat
            </div>
            <h2
              style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 20, textTransform: 'uppercase', lineHeight: 1, margin: '2px 0 0', overflowWrap: 'anywhere' }}
            >
              {talent.name}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="ed-tap"
            style={{ marginLeft: 'auto', background: 'none', border: 'none', color: 'var(--muted2)', cursor: 'pointer', padding: 4, minWidth: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}
          >
            <XIcon size={14} />
          </button>
        </div>

        {sent ? (
          <>
            <div role="status" style={{ ...bodyStyle, padding: 15, fontSize: 13, lineHeight: 1.5 }}>
              <p style={{ margin: 0, fontWeight: 700 }}>Proposition envoyée à {talent.name}.</p>
              <p style={{ margin: 0, color: 'var(--muted)' }}>
                {sent.conversationId
                  ? 'Elle a aussi été postée dans votre conversation.'
                  : 'Elle n\'a pas pu être postée dans une conversation : la personne la retrouvera dans ses contrats.'}
              </p>
              <p style={{ margin: 0, color: 'var(--muted)' }}>Suivez son statut dans vos contrats.</p>
            </div>
            <div style={{ ...footerStyle, padding: '12px 15px' }}>
              <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
                Fermer
              </button>
              <Link href="/espace-editeur/contrats" className="ep-btn-primary" style={{ ...footerBtn, textDecoration: 'none' }}>
                Voir les contrats
              </Link>
            </div>
          </>
        ) : (
          <>
            <div style={{ ...bodyStyle, padding: 15 }}>
              {field(
                `${id}-scope`,
                'Objet du contrat',
                null,
                <input
                  ref={firstRef}
                  id={`${id}-scope`}
                  className="ep-input"
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                  maxLength={CONTRACT_SCOPE_MAX}
                  placeholder="L'œuvre ou le périmètre, par exemple : tomes 1 à 3"
                  style={{ padding: '10px 12px' }}
                />,
              )}
              {works.length > 0 &&
                field(
                  `${id}-work`,
                  'Œuvre concernée',
                  null,
                  <>
                    <OnBrandSelect id={`${id}-work`} aria-label="Œuvre concernée" value={workId} onChange={(e) => setWorkId(e.target.value)} style={{ padding: '10px 12px' }}>
                      <option value="">Aucune œuvre en particulier</option>
                      {works.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.title}
                        </option>
                      ))}
                    </OnBrandSelect>
                    {workId && <span style={{ fontSize: 12, color: 'var(--muted)' }}>Si l&apos;œuvre est partagée, chaque membre de son groupe signe aussi.</span>}
                  </>,
                )}
              {field(
                `${id}-type`,
                'Type de contrat',
                null,
                <OnBrandSelect id={`${id}-type`} value={type} onChange={(e) => setType(e.target.value as ContractType)} style={{ padding: '10px 12px' }}>
                  {CONTRACT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {CONTRACT_TYPE_LABEL[t]}
                    </option>
                  ))}
                </OnBrandSelect>,
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
                {field(
                  `${id}-amount`,
                  'Montant garanti (€)',
                  amountErr,
                  <input
                    id={`${id}-amount`}
                    className="ep-input"
                    inputMode="numeric"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    aria-invalid={!!amountErr}
                    aria-describedby={amountErr ? `${id}-amount-err` : `${id}-hint`}
                    style={{ padding: '10px 12px' }}
                  />,
                )}
                {field(
                  `${id}-royalty`,
                  "Droits d'auteur (%)",
                  royaltyErr,
                  <input
                    id={`${id}-royalty`}
                    className="ep-input"
                    inputMode="decimal"
                    value={royalty}
                    onChange={(e) => setRoyalty(e.target.value)}
                    aria-invalid={!!royaltyErr}
                    aria-describedby={royaltyErr ? `${id}-royalty-err` : `${id}-hint`}
                    style={{ padding: '10px 12px' }}
                  />,
                )}
              </div>
              <p id={`${id}-hint`} style={{ margin: 0, fontSize: 11, color: 'var(--muted)' }}>
                Indiquez au moins un montant garanti (à-valoir ou rémunération) ou un taux de droits d&apos;auteur.
              </p>
              {field(
                `${id}-message`,
                'Message',
                null,
                <textarea
                  id={`${id}-message`}
                  className="ep-input"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  maxLength={CONTRACT_MESSAGE_MAX}
                  placeholder="Présentez la maison d'édition et l'offre…"
                  style={{ fontSize: 13, lineHeight: 1.45, minHeight: 80, resize: 'vertical', padding: 10 }}
                />,
              )}
              {error && (
                <p role="alert" style={{ ...errText, margin: 0 }}>
                  {error}
                </p>
              )}
            </div>
            <div style={{ ...footerStyle, padding: '12px 15px' }}>
              <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
                Annuler
              </button>
              <button type="button" onClick={() => void send()} disabled={!ready || pending} {...lock} aria-busy={pending} className="ep-btn-primary" style={footerBtn}>
                {pending ? 'Envoi…' : 'Envoyer la proposition'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
