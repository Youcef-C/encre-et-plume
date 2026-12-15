'use client';

// MR-2 « Objectifs de financement » on the support page: goal cards (title, description, progress bar and
// percentage, « 180 € / 300 € par mois »), and for the owner « Modifier », « ✕ » and « Ajouter un
// objectif ». The redesign draws the read-only aside card on the work page (oeuvre/Sidebar.tsx); the owner
// controls are the prototype's, in the support page's section idiom (SupportPageClient); « Monter » /
// « Descendre » reorder them like the tier cards (TierCard).
import { useEffect, useState } from 'react';
import type { FundingGoalDto, FundingGoalInput, FundingGoalsResponse, SupportScope } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { formatEuros } from '../../lib/work';
import { ArrowUpIcon, CheckIcon, PlusIcon, XIcon } from '../icons';
import { errText } from '../appels/modalShell';
import GoalEditorModal from './GoalEditorModal';

export const goalAmounts = (g: FundingGoalDto) => `${formatEuros(g.currentCents)} € / ${formatEuros(g.targetCents)} € par mois`;

export default function GoalsSection({ scope, scopeId }: { scope: SupportScope; scopeId: string }) {
  const [res, setRes] = useState<FundingGoalsResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<FundingGoalDto | 'new' | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setFailed(false);
    api
      .getFundingGoals(scope, scopeId)
      .then((r) => live && setRes(r))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [scope, scopeId]);

  async function run(action: () => Promise<FundingGoalsResponse>) {
    setActionError(null);
    try {
      setRes(await action());
      setConfirming(null);
    } catch (e) {
      setActionError(apiErrorMessage(e));
    }
  }

  async function save(input: FundingGoalInput) {
    const next = editing && editing !== 'new' ? await api.updateFundingGoal(editing.id, input) : await api.createFundingGoal({ scope, scopeId, ...input });
    setRes(next);
    setEditing(null);
  }

  const goals = res?.goals ?? [];
  const canEdit = res?.canEdit ?? false;
  // A creator who offers no goal shows no empty block to the public, only the owner sees « Aucun objectif défini ».
  if (!failed && res && goals.length === 0 && !canEdit) return null;

  return (
    <section aria-labelledby="ep-goals-title" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', borderBottom: '2px solid var(--ink)', paddingBottom: 9 }}>
        <h2 id="ep-goals-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 22, textTransform: 'uppercase', margin: 0 }}>
          Objectifs de financement
        </h2>
        <span style={{ fontSize: 13, color: 'var(--muted2)' }}>ce que débloquent vos soutiens</span>
      </div>

      {actionError && (
        <p role="alert" style={{ ...errText, margin: 0 }}>
          {actionError}
        </p>
      )}

      {failed ? (
        <p role="alert" style={{ margin: 0, fontSize: 13, color: 'var(--red-text)', fontWeight: 700 }}>
          Impossible de charger les objectifs.
        </p>
      ) : !res ? (
        <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>
          Chargement des objectifs…
        </p>
      ) : goals.length === 0 ? (
        <div className="ep-card" style={{ padding: '30px 16px', textAlign: 'center' }}>
          <p style={{ color: 'var(--muted)', fontSize: 14, margin: 0 }}>Aucun objectif défini</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 300px), 1fr))', gap: 16 }}>
          {goals.map((g, i) => {
            const reached = g.pct >= 100;
            return (
              <article key={g.id} style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4, padding: 16, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                  <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, overflowWrap: 'anywhere' }}>{g.title}</h3>
                  <b style={{ marginLeft: 'auto', color: reached ? 'var(--green)' : 'var(--red-text)', fontSize: 13 }}>{g.pct}%</b>
                </div>
                {g.description && <p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--muted)', overflowWrap: 'anywhere' }}>{g.description}</p>}
                <div
                  role="progressbar"
                  aria-valuenow={g.pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`${g.title}, ${g.pct} %, ${goalAmounts(g)}`}
                  style={{ height: 6, background: 'var(--line)', borderRadius: 4, overflow: 'hidden' }}
                >
                  <div style={{ height: '100%', width: `${g.pct}%`, background: reached ? 'var(--green)' : 'var(--red)' }} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--muted2)', fontWeight: 700 }}>
                  <span>{goalAmounts(g)}</span>
                  {reached && (
                    <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--green)' }}>
                      <CheckIcon size={12} />
                      Objectif atteint
                    </span>
                  )}
                </div>
                {canEdit && confirming !== g.id && (
                  <div style={{ display: 'flex', gap: 7, alignItems: 'center' }}>
                    <button type="button" onClick={() => setEditing(g)} aria-label={`Modifier l'objectif ${g.title}`} className="ep-btn-compact ep-btn-compact--secondary" style={{ minHeight: 36 }}>
                      Modifier
                    </button>
                    {i > 0 && (
                      <button type="button" onClick={() => void run(() => api.updateFundingGoal(g.id, { order: i - 1 }))} aria-label={`Monter l'objectif ${g.title}`} className="ep-btn-compact ep-btn-compact--secondary" style={{ minHeight: 36 }}>
                        <ArrowUpIcon size={12} />
                      </button>
                    )}
                    {i < goals.length - 1 && (
                      <button type="button" onClick={() => void run(() => api.updateFundingGoal(g.id, { order: i + 1 }))} aria-label={`Descendre l'objectif ${g.title}`} className="ep-btn-compact ep-btn-compact--secondary" style={{ minHeight: 36 }}>
                        <ArrowUpIcon size={12} style={{ transform: 'rotate(180deg)' }} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setConfirming(g.id)}
                      aria-label={`Supprimer l'objectif ${g.title}`}
                      className="ep-btn-danger-outline"
                      style={{ marginLeft: 'auto', minHeight: 36, minWidth: 36, padding: 6, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                    >
                      <XIcon size={13} />
                    </button>
                  </div>
                )}
                {canEdit && confirming === g.id && (
                  <div style={{ display: 'flex', gap: 7 }}>
                    <button type="button" onClick={() => setConfirming(null)} className="ep-btn-secondary" style={{ flex: 1, fontSize: 12, minHeight: 36 }}>
                      Annuler
                    </button>
                    <button type="button" onClick={() => void run(() => api.deleteFundingGoal(g.id))} className="ep-btn-danger" style={{ flex: 1, fontSize: 12, minHeight: 36 }}>
                      Supprimer l&apos;objectif
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {canEdit && (
        <button type="button" onClick={() => setEditing('new')} className="ep-btn-secondary" style={{ borderStyle: 'dashed', padding: 14, minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7 }}>
          <PlusIcon size={13} />
          Ajouter un objectif
        </button>
      )}

      {editing && <GoalEditorModal initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSave={save} />}
    </section>
  );
}
