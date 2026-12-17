'use client';

// DR-3 FE-7 — Work page aside. Replica of the redesign P2 aside: the ink « Soutenir l'œuvre » card,
// « Détails », then (ShareReportBox) « Avertissements ». Funding goals are real data the redesign
// does not draw — kept as one more surface card in the same idiom. One file for the small,
// always-co-rendered sections (ponytail). The creative team moved to the hero credits.
// Task 24: the « Édition » card (EditorCard), the publisher tools, is one more card in the same idiom.
import { useEffect, useState } from 'react';
import type { AccountSummary, FundingGoalDto, WorkDetail } from '@encre-et-plume/shared';
import { getScoutState, getSupportTiers, scoutWork, unscoutWork } from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { sinceLabel, formatEuros } from '../../lib/work';
import SupportChooser from '../soutien/SupportChooser';
import EditorContactModal from '../espace-editeur/EditorContactModal';
import { CheckIcon, PlusIcon } from '../icons';
import Toast from '../Toast';
import { useReadOnly } from '../../lib/viewAs';

export const asideCard: React.CSSProperties = { background: 'var(--surface)', borderRadius: 4, padding: 17 };
export const asideEyebrow: React.CSSProperties = {
  fontSize: 10,
  letterSpacing: '.16em',
  textTransform: 'uppercase',
  color: 'var(--muted2)',
  fontWeight: 700,
};

/** Halftone dot avatar (redesign idiom: a light #cfcfce disc with ink dots in BOTH themes, derived
 *  from the never-inverting --thumb / --on-thumb) or the member's real avatar. */
export function dotAvatar(size: number, avatar: string | null): React.CSSProperties {
  const base: React.CSSProperties = { width: size, height: size, borderRadius: '50%', flex: 'none' };
  return avatar
    ? { ...base, backgroundImage: `url(${avatar})`, backgroundSize: 'cover', backgroundPosition: 'center' }
    : {
        ...base,
        backgroundColor: 'color-mix(in srgb, var(--thumb) 80%, var(--on-thumb))',
        backgroundImage: 'radial-gradient(var(--on-thumb) 1.4px,transparent 1.5px)',
        backgroundSize: '5px 5px',
      };
}

export function DetailsSidebar({ format, publishedAt }: { format: string; publishedAt: string | null }) {
  // The redesign also draws « Rythme » and « Langue »; the API carries neither, so only real rows show.
  const rows: [string, string][] = [['Type', format]];
  const since = sinceLabel(publishedAt);
  if (since) rows.push(['Depuis', since]);

  return (
    <div style={asideCard}>
      <div style={{ ...asideEyebrow, marginBottom: 11 }}>Détails</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, fontSize: 12, color: 'var(--muted)' }}>
        {rows.map(([label, value]) => (
          <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
            <span>{label}</span>
            <b style={{ color: 'var(--ink)', textAlign: 'right' }}>{value}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

export function SupportCard({ work }: { work: { id: string; slug: string; title: string } }) {
  // MR-1: the drawn « 3 € / mois » is the cheapest REAL tier; no tier (or the lookup failing) → « Soutenir ».
  const [from, setFrom] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    getSupportTiers('project', work.id)
      .then((p) => live && p.tiers.length > 0 && setFrom(Math.min(...p.tiers.map((t) => t.priceCents))))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [work.id]);

  return (
    <div
      id="soutenir"
      // Near-black in both redesign frames → the bar tokens, never --ink (which turns light in dark).
      style={{ background: 'var(--bar)', color: 'var(--bar-text)', borderRadius: 4, padding: 17, display: 'flex', flexDirection: 'column', gap: 11 }}
    >
      <div style={{ ...asideEyebrow, color: 'var(--red-text)' }}>Soutenir l&apos;œuvre</div>
      <div style={{ fontSize: 12, lineHeight: 1.5, color: 'color-mix(in srgb, var(--bar-text) 70%, var(--bar))' }}>
        Débloqués grâce à vos soutiens : les chapitres 7 jours avant, et les planches de travail.
      </div>
      {/* Opens the drawn « Soutenir » chooser (sign-in is asked for there, before any payment). */}
      <button type="button" onClick={() => setOpen(true)} className="ep-btn-primary ep-oeuvre-tap" style={{ width: '100%', fontSize: 12, padding: 9 }}>
        {from === null ? 'Soutenir' : `${formatEuros(from)} € / mois`}
      </button>
      {open && <SupportChooser work={work} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function FundingGoals({ goals }: { goals: FundingGoalDto[] }) {
  if (goals.length === 0) return null;

  return (
    <div style={asideCard}>
      <div style={asideEyebrow}>Objectifs de financement</div>
      <div style={{ fontSize: 12, color: 'var(--muted)', margin: '6px 0 13px' }}>Débloqués grâce à vos soutiens</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
        {goals.map((goal) => (
          <div key={goal.id}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6, fontSize: 12 }}>
              <b>{goal.title}</b>
              <b style={{ marginLeft: 'auto', color: 'var(--red-text)' }}>{goal.pct}%</b>
            </div>
            <div
              role="progressbar"
              aria-valuenow={goal.pct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={goal.title}
              style={{ height: 3, background: 'var(--line)' }}
            >
              <div style={{ height: '100%', background: 'var(--red)', width: `${goal.pct}%` }} />
            </div>
            <div style={{ fontSize: 11, color: 'var(--muted2)', marginTop: 5 }}>
              {formatEuros(goal.currentCents)} € / {formatEuros(goal.targetCents)} € par mois
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Task 24 « Édition »: the publisher tools on a work page. The page shows it to verified publishers and admins only
 *  (`useStaffView`, the viewed role); the API re-checks. « Ajouter à À repérer » is optimistic and rolls back with a
 *  toast; « Contacter les artistes » opens the publisher space's contact flow, addressed to the credited creators. */
export function EditorCard({ work, account }: { work: Pick<WorkDetail, 'id' | 'title' | 'team'>; account: AccountSummary | null }) {
  const [scouted, setScouted] = useState<boolean | null>(null); // null until read
  const { lock } = useReadOnly(); // Task 25
  const [busy, setBusy] = useState(false);
  const [contact, setContact] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    getScoutState(work.id)
      .then((r) => live && setScouted(r.scouted))
      .catch(() => live && setScouted(false)); // an add is idempotent, so a wrong « false » costs nothing
    return () => {
      live = false;
    };
  }, [work.id]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);
  // One entry per person (a creator can hold two credits), never the viewer.
  const members = [...new Map(work.team.filter((m) => m.id !== account?.id).map((m) => [m.id, m])).values()];

  async function toggle() {
    const was = !!scouted;
    setScouted(!was);
    setBusy(true);
    try {
      await (was ? unscoutWork(work.id) : scoutWork(work.id));
    } catch (e) {
      setScouted(was);
      setToast(apiErrorMessage(e, "Impossible d'enregistrer dans À repérer."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="oeuvre-editor-title" style={{ ...asideCard, display: 'flex', flexDirection: 'column', gap: 11 }}>
      <div id="oeuvre-editor-title" style={asideEyebrow}>
        Édition
      </div>
      <button
        type="button"
        onClick={() => void toggle()}
        aria-pressed={!!scouted}
        disabled={scouted === null || busy}
        {...lock}
        className="ep-btn-secondary ep-oeuvre-tap"
        style={{ width: '100%', fontSize: 12, padding: 9, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
      >
        {scouted ? <CheckIcon size={13} /> : <PlusIcon size={13} />}
        {scouted ? "Retirer d'À repérer" : 'Ajouter à À repérer'}
      </button>
      <button
        type="button"
        onClick={() => setContact(true)}
        disabled={members.length === 0}
        {...lock}
        className="ep-btn-dark ep-oeuvre-tap"
        style={{ width: '100%', fontSize: 12, padding: 9 }}
      >
        Contacter les artistes
      </button>
      {contact && <EditorContactModal workTitle={work.title} members={members} onClose={() => setContact(false)} />}
      <Toast message={toast} />
    </section>
  );
}
