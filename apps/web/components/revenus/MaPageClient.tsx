'use client';

// MR-5 « Revenus » › « Ma page de soutien » (route /revenus/ma-page): the creator's own page of support,
// edited from here. The prototype's MA PAGE DE SOUTIEN section in the redesign tokens: the explaining panel
// with « Aperçu page publique », « Mes paliers » (the MR-1 tier cards in owner mode, « Ajouter un palier »)
// and the MR-2 goals. Everything reuses the support page's components; the API checks ownership.
// Recorded deviations: the panel's 👤 is dropped (no emoji); « abonné·es personnel·les » becomes
// « les personnes abonnées à votre page »; the goals keep their support-page heading (GoalsSection).
import { useCallback, useState } from 'react';
import Link from 'next/link';
import type { SupportTierDto, SupportTierInput, SupportTiersResponse } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useSession } from '../../lib/session';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { PlusIcon } from '../icons';
import { errText } from '../appels/modalShell';
import { TierCard } from '../soutien/TierCard';
import TierEditorModal from '../soutien/TierEditorModal';
import GoalsSection from '../soutien/GoalsSection';

const sectionTitle: React.CSSProperties = { fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 22, textTransform: 'uppercase', margin: 0 };

export default function MaPageClient() {
  const { account } = useSession();
  const me = account?.id ?? '';
  const load = useCallback(() => api.getSupportTiers('profile', me), [me]);
  const f = useFetchState(load, [load]);
  const [page, setPage] = useOverride<SupportTiersResponse | null>(f.data);
  const [editing, setEditing] = useState<SupportTierDto | 'new' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  if (!account) return null; // the shell gates signed-out visitors

  const tiers = page?.tiers ?? [];

  async function ownerAction(run: () => Promise<SupportTiersResponse>) {
    setActionError(null);
    try {
      setPage(await run());
    } catch (e) {
      setActionError(apiErrorMessage(e));
    }
  }

  async function saveTier(input: SupportTierInput) {
    const res = editing && editing !== 'new' ? await api.updateSupportTier(editing.id, input) : await api.createSupportTier({ scope: 'profile', scopeId: me, ...input });
    setPage(res);
    setEditing(null);
  }

  return (
    <>
      <div className="ep-rev-card ep-rev-pad" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <p style={{ flex: '1 1 240px', margin: 0, fontSize: 13, lineHeight: 1.5 }}>
          <b>Soutien de votre profil.</b> Ces paliers et objectifs s&apos;affichent quand une personne soutient <b>{account.displayName}</b> directement,
          distinct du soutien partagé d&apos;un projet.
        </p>
        <Link href={`/soutenir/profil/${account.slug}`} className="ep-btn-dark ep-rev-action" style={{ flex: 'none' }}>
          Aperçu page publique
        </Link>
      </div>

      <section aria-labelledby="ep-rev-tiers-title" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', borderBottom: '2px solid var(--ink)', paddingBottom: 9 }}>
          <h2 id="ep-rev-tiers-title" style={sectionTitle}>
            Mes paliers
          </h2>
          <span style={{ fontSize: 13, color: 'var(--muted2)' }}>ce que reçoivent les personnes abonnées à votre page</span>
        </div>

        {actionError && (
          <p role="alert" style={{ ...errText, margin: 0 }}>
            {actionError}
          </p>
        )}

        {f.state === 'error' ? (
          <div role="alert" style={{ textAlign: 'center', padding: '20px 0' }}>
            <p style={{ color: 'var(--red-text)', fontSize: 13, fontWeight: 700, margin: '0 0 12px' }}>Impossible de charger les paliers.</p>
            <button type="button" onClick={f.retry} className="ep-btn-primary" style={{ minHeight: 44 }}>
              Réessayer
            </button>
          </div>
        ) : !page ? (
          <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>
            Chargement des paliers…
          </p>
        ) : tiers.length === 0 ? (
          <p className="ep-rev-card ep-rev-empty">Aucun palier pour l&apos;instant</p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 300px), 1fr))', gap: 16 }}>
            {tiers.map((t, i) => (
              <TierCard
                key={t.id}
                tier={t}
                selected={false}
                current={false}
                owner={{
                  onEdit: () => setEditing(t),
                  onMove: tiers.length > 1 ? (to) => void ownerAction(() => api.updateSupportTier(t.id, { order: to })) : undefined,
                  index: i,
                  last: i === tiers.length - 1,
                  onDelete: () => ownerAction(() => api.deleteSupportTier(t.id)),
                }}
              />
            ))}
          </div>
        )}

        {page && (
          <button
            type="button"
            onClick={() => setEditing('new')}
            className="ep-btn-secondary"
            style={{ borderStyle: 'dashed', padding: 14, minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7 }}
          >
            <PlusIcon size={13} />
            Ajouter un palier
          </button>
        )}
      </section>

      <GoalsSection scope="profile" scopeId={me} />

      {editing && <TierEditorModal initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSave={saveTier} />}
    </>
  );
}
