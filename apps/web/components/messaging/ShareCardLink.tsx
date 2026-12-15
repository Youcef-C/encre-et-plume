// PUB-5: the card of a work, illustration or chapter shared in a message (cover or hatch, title). One component for
// the messaging widget and the AD-11 oversight thread.
import type { ShareCard } from '@encre-et-plume/shared';

export default function ShareCardLink({ share }: { share: ShareCard }) {
  return (
    <a
      href={share.url}
      style={{ display: 'flex', alignItems: 'center', gap: 9, maxWidth: 260, padding: 6, background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: 4, textDecoration: 'none' }}
    >
      <span
        aria-hidden="true"
        style={{
          width: 44,
          height: 56,
          flex: 'none',
          borderRadius: 4,
          border: '1px solid var(--line)',
          background: share.imageUrl ? `center/cover url(${share.imageUrl})` : 'repeating-linear-gradient(45deg,var(--hatch) 0 2px,transparent 2px 7px)',
        }}
      />
      <span style={{ fontSize: 12, fontWeight: 700, lineHeight: 1.35, overflowWrap: 'anywhere' }}>{share.title}</span>
    </a>
  );
}
