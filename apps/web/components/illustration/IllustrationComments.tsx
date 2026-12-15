'use client';

// DR-6 FE-5 + PUB-2 — comments section. Redesign P19: a 1px line rule above, Anton 20 "Commentaires N",
// then the shared thread (composer, replies, hearts, « Signaler »).
import type { AccountSummary } from '@encre-et-plume/shared';
import CommentThread from '../comments/CommentThread';

export default function IllustrationComments({ illustrationId, account }: { illustrationId: string; account: AccountSummary | null }) {
  return (
    <section className="ep-illus-comments" style={{ borderTop: '1px solid var(--line)', paddingTop: 16 }}>
      <CommentThread
        targetType="illustration"
        targetId={illustrationId}
        account={account}
        heading={(total) => (
          <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 20, textTransform: 'uppercase', margin: 0 }}>
            Commentaires <span style={{ fontSize: 14, color: 'var(--muted2)', fontWeight: 400 }}>{total}</span>
          </h2>
        )}
      />
    </section>
  );
}
