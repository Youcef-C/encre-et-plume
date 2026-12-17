'use client';

// Task 26: a member's door to the publisher space from /parametres (shown to role `utilisateur` only). The request
// form itself lives on /espace-editeur (EditorVerificationGuard); here a pending request just says so.
import Link from 'next/link';
import { getEditorAccess } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';

export default function MaisonEditionSettings() {
  const access = useFetchState(() => getEditorAccess(), []);
  if (access.state === 'loading') return <div className="ep-set-row" aria-busy="true" style={{ minHeight: 58 }} />;
  const pending = access.data?.request?.status === 'pending';

  return (
    <div className="ep-set-row">
      <span className="ep-set-text">
        <h3 className="ep-set-title">Espace édition</h3>
        <span className="ep-set-desc">
          {pending
            ? "Votre demande d'accès à l'espace édition est en cours d'examen."
            : "Repérez des talents et proposez des contrats au nom de votre maison d'édition."}
        </span>
      </span>
      {!pending && (
        <span className="ep-set-ctl">
          <Link
            href="/espace-editeur"
            className="ep-btn-compact ep-btn-compact--secondary"
            style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}
          >
            Demander l&apos;accès à l&apos;espace édition
          </Link>
        </span>
      )}
    </div>
  );
}
