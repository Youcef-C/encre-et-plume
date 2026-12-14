'use client';

// DR-6 FE-T3 (FE-5, FE-10, FE-11) — comments section. Redesign P19: a 1px line rule above, Anton 20
// "Commentaires · N", a composer (38px dot avatar + input + ink "Publier"). No comment list data
// exists for illustrations yet (PUB-2 owns it): the redesign's comment cards can't be filled, so the
// empty state + the labeled stub composer remain the honest surface.
import type { AccountSummary } from '@encre-et-plume/shared';
import { usePersonalAction } from '../../lib/usePersonalAction';

export default function IllustrationComments({ account }: { account: AccountSummary | null }) {
  const { trigger, notice } = usePersonalAction(account);

  return (
    <section className="ep-illus-comments" style={{ borderTop: '1px solid var(--line)', paddingTop: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 20, textTransform: 'uppercase', margin: 0 }}>
        Commentaires <span style={{ fontSize: 14, color: 'var(--muted2)', fontWeight: 400 }}>0</span>
      </h2>
      <div className="ep-illus-composer" style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
        <span
          aria-hidden="true"
          style={{
            width: 38,
            height: 38,
            borderRadius: '50%',
            flex: '0 0 auto',
            backgroundColor: 'var(--chip)',
            backgroundImage: 'radial-gradient(var(--ink) 1.4px,transparent 1.5px)',
            backgroundSize: '5px 5px',
          }}
        />
        <div style={{ flex: 1, minWidth: 0, display: 'flex', gap: 8 }}>
          <label htmlFor="illustration-comment-composer" className="sr-only">
            Ajouter un commentaire
          </label>
          <input
            id="illustration-comment-composer"
            placeholder="Ajouter un commentaire…"
            style={{
              flex: 1,
              minWidth: 0,
              border: '1px solid var(--line)',
              borderRadius: 4,
              padding: '10px 12px',
              fontSize: 13,
              fontFamily: 'inherit',
              background: 'var(--surface)',
              color: 'var(--ink)',
              boxSizing: 'border-box',
            }}
          />
          <button type="button" onClick={trigger} className="ep-btn-dark" style={{ padding: '10px 15px', whiteSpace: 'nowrap', flex: '0 0 auto' }}>
            Publier
          </button>
        </div>
      </div>

      {notice && (
        <p role="status" style={{ margin: 0, fontSize: 12, color: 'var(--muted)', fontWeight: 700 }}>
          Bientôt disponible
        </p>
      )}

      <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>
        Aucun commentaire pour le moment. Lancez la discussion.
      </p>
    </section>
  );
}
