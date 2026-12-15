'use client';

// PUB-6 — one « Signaler » entry for every surface: anonymous goes to sign-in (F-1), a member gets
// the modal, success shows a « Signalement envoyé » toast. Render `element` once in the host.
import { useCallback, useEffect, useState } from 'react';
import type { AccountSummary } from '@encre-et-plume/shared';
import { useAuthGate } from './useAuthGate';
import ReportModal, { type ReportTarget } from '../components/report/ReportModal';
import Toast from '../components/Toast';

export function useReport(account: AccountSummary | null) {
  const gate = useAuthGate(account);
  const [target, setTarget] = useState<ReportTarget | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    if (!sent) return;
    const t = setTimeout(() => setSent(false), 3000);
    return () => clearTimeout(t);
  }, [sent]);

  const open = useCallback(
    (t: ReportTarget) => gate(() => setTarget(t)),
    [gate],
  );

  const element = (
    <>
      {target && (
        <ReportModal
          target={target}
          onClose={() => setTarget(null)}
          onSent={() => {
            setTarget(null);
            setSent(true);
          }}
        />
      )}
      <Toast message={sent ? 'Signalement envoyé' : null} />
    </>
  );
  return { open, element };
}
