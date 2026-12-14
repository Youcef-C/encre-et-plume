import type { ReactNode } from 'react';
import './auth.css';

// Redesign P23 — one auth card on the grey paper; its head is the page's <h1>.
//   default = the main cards (« Se connecter », « Vérification en deux étapes », « Créer un compte »)
//   state   = the five short states (1px ink outline, smaller head)
export default function AuthCard({ title, state, children }: { title: ReactNode; state?: boolean; children: ReactNode }) {
  return (
    <div className="ep-auth-page">
      <section className={state ? 'ep-auth-card ep-auth-card--state' : 'ep-auth-card'}>
        <h1 className="ep-auth-card__head">{title}</h1>
        <div className="ep-auth-card__body">{children}</div>
      </section>
    </div>
  );
}
