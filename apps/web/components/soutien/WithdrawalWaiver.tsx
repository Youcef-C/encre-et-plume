'use client';

// MR-7 fix round 1 (C. conso L221-21, L221-28 13°): a subscription opens the premium chapters and perks at once, so the
// right of withdrawal is lost only with the supporter's express request and waiver, given here before the payment. The
// API refuses a subscription without it and records when it was given. COUNSEL REVIEW: wording ruled by the owner, to be
// confirmed by counsel.
import OnBrandCheckbox from '../form/OnBrandCheckbox';

export const WITHDRAWAL_WAIVER_LABEL = "Je demande l'accès immédiat et je renonce à mon droit de rétractation";

export default function WithdrawalWaiver({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <OnBrandCheckbox
      label={<span style={{ fontSize: 12, lineHeight: 1.5 }}>{WITHDRAWAL_WAIVER_LABEL}</span>}
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}
