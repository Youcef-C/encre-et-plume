'use client';

// PUB-4: « Suivre » on a creator profile, a work's credits and an illustration's artist card.
// One-way follow, separate from the MC-8 connection. Optimistic: the state and count flip at once,
// the button is disabled (with a spinner) during the request, and a failure reverts with a toast.
import { useEffect, useRef, useState } from 'react';
import type { AccountSummary } from '@encre-et-plume/shared';
import { CheckIcon, PlusIcon } from './icons';
import HoverSwapButton from './HoverSwapButton';
import Toast from './Toast';
import { useAuthGate } from '../lib/useAuthGate';
import { followCreator, unfollowCreator, getFollowers } from '../lib/api';
import { useReadOnly } from '../lib/viewAs';

interface FollowState {
  isFollowing: boolean;
  followers: number;
}

export default function FollowButton({
  creatorId,
  name,
  account,
  initial,
  onChange,
  compact = false,
  style,
}: {
  creatorId: string;
  name: string;
  account: AccountSummary | null;
  /** Known state (profile). Without it the button fetches its own (work credits, illustration). */
  initial?: FollowState;
  onChange?: (isFollowing: boolean, followers: number) => void;
  compact?: boolean;
  style?: React.CSSProperties;
}) {
  const gate = useAuthGate(account);
  const { readOnly } = useReadOnly(); // Task 25
  const [state, setState] = useState<FollowState>(initial ?? { isFollowing: false, followers: 0 });
  const [pending, setPending] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const isSelf = Boolean(account) && account?.id === creatorId;

  // Once the viewer has acted, their state outranks a refetched `initial` that may predate the click.
  const acted = useRef(false);
  useEffect(() => {
    if (initial && !acted.current) setState(initial);
  }, [initial?.isFollowing, initial?.followers]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (initial || !account || isSelf) return;
    let live = true;
    getFollowers(creatorId, { limit: 1 })
      .then((r) => live && setState({ isFollowing: r.isFollowing, followers: r.count }))
      .catch(() => {}); // the button stays « Suivre »; a click still works
    return () => {
      live = false;
    };
  }, [creatorId, account, isSelf, initial]);

  if (isSelf) return null;

  async function toggleNow() {
    const prev = state;
    acted.current = true;
    const next = { isFollowing: !prev.isFollowing, followers: Math.max(0, prev.followers + (prev.isFollowing ? -1 : 1)) };
    setState(next);
    onChange?.(next.isFollowing, next.followers);
    setPending(true);
    try {
      await (prev.isFollowing ? unfollowCreator(creatorId) : followCreator(creatorId));
    } catch {
      setState(prev);
      onChange?.(prev.isFollowing, prev.followers);
      setToast('Impossible de modifier votre abonnement.');
      clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setToast(null), 3000);
    } finally {
      setPending(false);
    }
  }

  const toggle = () => gate(() => void toggleNow());

  const spinner = pending ? (
    <span
      aria-hidden="true"
      style={{ width: 11, height: 11, border: '2px solid currentColor', borderTopColor: 'transparent', borderRadius: '50%', animation: 'ep-spin 0.7s linear infinite' }}
    />
  ) : null;

  return (
    <>
      <HoverSwapButton
        restLabel={
          state.isFollowing ? (
            <>
              {spinner ?? <CheckIcon size={13} style={{ color: 'var(--green)' }} />}
              Suivi
            </>
          ) : (
            <>
              {spinner ?? (compact && <PlusIcon size={12} />)}
              Suivre
            </>
          )
        }
        hoverLabel="Ne plus suivre"
        ariaLabel={state.isFollowing ? `Ne plus suivre ${name}` : `Suivre ${name}`}
        pressed={state.isFollowing}
        disabled={pending || readOnly}
        busy={gate.pending}
        compact={compact}
        idleIntent={state.isFollowing ? undefined : 'primary'}
        style={style}
        onClick={() => void toggle()}
      />
      <Toast message={toast} />
    </>
  );
}
