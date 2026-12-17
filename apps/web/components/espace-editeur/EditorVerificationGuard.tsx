'use client';

// PE-1: what an editor whose maison is not verified yet (or, Task 26, a member) sees instead of the space. Never renders the
// space itself; the API's RolesGuard refuses the data regardless. The request is what AD-3's admin
// queue lists and decides on.
import { useEffect, useState } from 'react';
import type { ApiError, EditorVerificationRequestDto } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import { useSession } from '../../lib/session';
import { useReadOnly } from '../../lib/viewAs';

/** `member` (Task 26): a member asking for the space, who gets an intro above the form. */
export default function EditorVerificationGuard({ member = false }: { member?: boolean }) {
  const { refresh } = useSession();
  const { lock } = useReadOnly(); // « Voir en tant que » of a member
  const access = useFetchState(() => api.getEditorAccess(), []);
  // The DB wins over a stale session flag: once verified there, reload the session so the gate opens.
  const verifiedInDb = access.data?.verified === true;
  useEffect(() => {
    if (verifiedInDb) void refresh();
  }, [verifiedInDb, refresh]);
  const [created, setCreated] = useState<EditorVerificationRequestDto | null>(null);
  const [houseName, setHouseName] = useState('');
  const [website, setWebsite] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (access.state === 'loading' || verifiedInDb) {
    // The hook keeps 'loading' (and retries on its own) for transient failures.
    return <main role="status" aria-label="Chargement" className="ep-skeleton-delayed" style={{ maxWidth: 640, margin: '48px auto', padding: '0 20px' }}>
      <div style={{ height: 36, width: '60%', marginBottom: 14, borderRadius: 4, background: 'var(--line)' }} />
      <div style={{ height: 160, borderRadius: 4, border: '1px solid var(--line)', background: 'var(--surface)' }} />
    </main>;
  }
  if (access.state === 'error' || !access.data) {
    const forbidden = (access.error as { statusCode?: number } | null)?.statusCode === 403;
    return (
      <div role="alert" style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ fontSize: 32, marginBottom: 10 }}>
          {forbidden ? '403, accès réservé aux éditeurs vérifiés' : 'Impossible de charger votre statut de vérification'}
        </h1>
        {!forbidden && (
          <button type="button" className="ep-btn-secondary" onClick={access.retry} style={{ minHeight: 44, padding: '10px 20px' }}>
            Réessayer
          </button>
        )}
      </div>
    );
  }

  const request = created ?? access.data.request;
  const pending = request?.status === 'pending';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setCreated(await api.requestEditorVerification({ houseName, ...(website && { website }), ...(message && { message }) }));
    } catch (err) {
      const m = (err as ApiError).message;
      setError(Array.isArray(m) ? m.join(' ') : m || 'Envoi impossible, réessayez.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main style={{ maxWidth: 640, margin: '48px auto', padding: '0 20px' }}>
      <h1 className="ep-page-title" style={{ fontSize: 32, marginBottom: 10 }}>Vérification en attente</h1>
      <p style={{ color: 'var(--muted)', fontSize: 15, marginBottom: 20 }}>
        L’espace édition est réservé aux maisons vérifiées par l’équipe. Votre compte n’est pas encore vérifié.
      </p>

      {member && !pending && (
        <p style={{ fontSize: 15, marginBottom: 14 }}>
          Vous représentez une maison d&apos;édition ? Demandez l&apos;accès à l&apos;espace édition. L&apos;équipe vérifie chaque demande.
        </p>
      )}
      {pending ? (
        <section className="ep-card" role="status" style={{ padding: 18 }}>
          <b>Demande envoyée</b>
          <p style={{ margin: '6px 0 0', fontSize: 14, color: 'var(--muted)' }}>
            {request.houseName} : l’équipe examine votre demande. Vous aurez accès à l’espace dès sa validation.
          </p>
        </section>
      ) : (
        <form onSubmit={submit} className="ep-card" style={{ padding: 18, display: 'grid', gap: 12 }}>
          {request?.status === 'rejected' && (
            <p role="status" style={{ margin: 0, fontSize: 14 }}>
              Votre dernière demande a été refusée{request.decisionNote ? ` : ${request.decisionNote}` : ''}. Vous pouvez en envoyer une nouvelle.
            </p>
          )}
          <label className="ep-label" htmlFor="ev-house">Nom de la maison d’édition</label>
          <input id="ev-house" className="ep-input" required maxLength={120} value={houseName} onChange={(e) => setHouseName(e.target.value)} />
          <label className="ep-label" htmlFor="ev-site">Site web (facultatif)</label>
          <input id="ev-site" className="ep-input" type="url" placeholder="https://" maxLength={300} value={website} onChange={(e) => setWebsite(e.target.value)} />
          <label className="ep-label" htmlFor="ev-msg">Message pour l’équipe (facultatif)</label>
          <textarea id="ev-msg" className="ep-input" rows={4} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
          {error && <p role="alert" style={{ margin: 0, color: 'var(--danger)', fontSize: 13 }}>{error}</p>}
          <button type="submit" className="ep-btn-primary" disabled={busy || !houseName.trim()} {...lock} style={{ minHeight: 44, padding: '10px 20px' }}>
            Demander la vérification
          </button>
        </form>
      )}
    </main>
  );
}
