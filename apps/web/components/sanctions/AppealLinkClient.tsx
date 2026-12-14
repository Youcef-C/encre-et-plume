'use client';

// AD-13: the page the sanction e-mail links to. A banned person has no session, so the signed one-time link
// (token in the query) is the credential: it shows the sanction and the appeal form, nothing else.
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { appealByToken, getSanctionByToken } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import SanctionCard from './SanctionCard';

function Inner() {
  const token = useSearchParams().get('token') ?? '';
  const { state, data, retry } = useFetchState(() => getSanctionByToken(token), [token]);
  return (
    <div style={{ maxWidth: 720, margin: '0 auto', padding: '32px 20px' }}>
      <h1 className="ep-page-title" style={{ fontSize: 32, marginBottom: 16 }}>
        Faire appel d&apos;une sanction
      </h1>
      {!token || state === 'error' ? (
        <div className="ep-card" style={{ padding: 17 }} role="alert">
          <p style={{ margin: 0, fontWeight: 700, color: 'var(--red-text)' }}>Ce lien d&apos;appel n&apos;est plus valable.</p>
          <p style={{ margin: '6px 0 0', color: 'var(--muted)' }}>Utilisez le lien de l&apos;e-mail le plus récent, ou écrivez-nous depuis la page d&apos;aide.</p>
        </div>
      ) : state === 'loading' || !data ? (
        <div role="status" aria-busy="true" aria-label="Chargement de la sanction" className="ep-skeleton-delayed ep-card" style={{ height: 120 }} />
      ) : (
        <SanctionCard s={data.sanction} onAppeal={(m) => appealByToken(token, m)} onChanged={retry} />
      )}
    </div>
  );
}

export default function AppealLinkClient() {
  return (
    <Suspense fallback={<div aria-busy="true" style={{ minHeight: 300 }} />}>
      <Inner />
    </Suspense>
  );
}
