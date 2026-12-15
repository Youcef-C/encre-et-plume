import type { CSSProperties, ReactNode } from 'react';
import { CONTRACT_STATUS_LABEL, type ApplicationStatus, type ContractStatus } from '@encre-et-plume/shared';
import { CheckIcon, XIcon } from '../icons';

// Shared status badge — redesign P11/P12: « ● En attente » red outline, « Acceptée » white on green,
// « Refusée » muted outline. Also used by the /appels board card + call detail. U-4 rule: the
// check/cross marks are pictograms (icons.tsx), never the "✓"/"✕" characters; the dot stays
// typography. Refusée text is --muted (the drawn --muted2 is ~3.9:1 at 11px, under AA).
// PE-4 reuses it for the contract statuses: open ones outlined (red, then ink), signed green, declined muted.
const MAP: Record<ApplicationStatus | ContractStatus, { mark: ReactNode; label: string; style: CSSProperties }> = {
  pending: {
    mark: null,
    label: '● En attente',
    style: { color: 'var(--red-text)', border: '1px solid var(--red)' },
  },
  accepted: {
    mark: <CheckIcon size={10} />,
    label: 'Acceptée',
    style: { color: '#fff', background: 'var(--green)', border: '1px solid var(--green)' },
  },
  rejected: {
    mark: <XIcon size={10} />,
    label: 'Refusée',
    style: { color: 'var(--muted)', border: '1px solid var(--muted2)' },
  },
  proposed: { mark: null, label: CONTRACT_STATUS_LABEL.proposed, style: { color: 'var(--red-text)', border: '1px solid var(--red)' } },
  negotiation: { mark: null, label: CONTRACT_STATUS_LABEL.negotiation, style: { color: 'var(--ink)', border: '1px solid var(--ink)' } },
  signed: {
    mark: <CheckIcon size={10} />,
    label: CONTRACT_STATUS_LABEL.signed,
    style: { color: '#fff', background: 'var(--green)', border: '1px solid var(--green)' },
  },
  declined: {
    mark: <XIcon size={10} />,
    label: CONTRACT_STATUS_LABEL.declined,
    style: { color: 'var(--muted)', border: '1px solid var(--muted2)' },
  },
  // CS-11: closed by the platform (its addressee's account was erased): muted like a decline, no mark (nobody refused).
  void: { mark: null, label: CONTRACT_STATUS_LABEL.void, style: { color: 'var(--muted)', border: '1px dashed var(--muted2)' } },
};

export default function StatusBadge({ status }: { status: ApplicationStatus | ContractStatus }) {
  const { mark, label, style } = MAP[status];
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontSize: 11,
        fontWeight: 700,
        borderRadius: 4,
        padding: '4px 9px',
        whiteSpace: 'nowrap',
        flex: 'none',
        ...style,
      }}
    >
      {mark}
      {label}
    </span>
  );
}
