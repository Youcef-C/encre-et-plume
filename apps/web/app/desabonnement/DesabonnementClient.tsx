'use client';

// F-15: /desabonnement?token=… — public unsubscribe landing page.
// POSTs the token once on mount; renders success or error state.

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { unsubscribe } from '../../lib/api';
import AuthCard from '../../components/auth/AuthCard';

type PageState = 'loading' | 'success' | 'error';

export default function DesabonnementClient() {
  const params = useSearchParams();
  const token = params.get('token');
  const [state, setState] = useState<PageState>('loading');
  const [group, setGroup] = useState<string | null>(null);
  const didRun = useRef(false);

  useEffect(() => {
    if (didRun.current) return;
    didRun.current = true;

    if (!token) {
      setState('error');
      return;
    }

    unsubscribe(token)
      .then((data) => {
        setGroup(data.group);
        setState('success');
      })
      .catch(() => setState('error'));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Redesign P23, short state « Désabonnement ». The real unsubscribe is per e-mail category (not
  // only the newsletter the redesign names), so the category is shown when the API returns it.
  return (
    <AuthCard state title="Désabonnement">
      {state === 'loading' && <p className="ep-auth-text">Traitement en cours…</p>}

      {state === 'success' && (
        <div role="status" aria-live="polite" className="ep-auth-stack">
          <p className="ep-auth-text">
            Vous ne recevrez plus ces e-mails. Les notifications du site restent actives.
          </p>
          {group && (
            <p className="ep-auth-text">
              Catégorie : <strong style={{ color: 'var(--ink)' }}>{group}</strong>
            </p>
          )}
          <Link href="/parametres" className="ep-btn-primary ep-auth-submit">
            Régler mes notifications
          </Link>
        </div>
      )}

      {state === 'error' && (
        <div role="alert" aria-live="polite" className="ep-auth-stack">
          <p className="ep-auth-text" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
            Lien invalide
          </p>
          <p className="ep-auth-text">
            Ce lien de désinscription est invalide ou a expiré. Veuillez utiliser le lien présent dans votre dernier e-mail.
          </p>
          <Link href="/parametres" className="ep-btn-secondary ep-auth-submit">
            Régler mes notifications
          </Link>
        </div>
      )}
    </AuthCard>
  );
}
