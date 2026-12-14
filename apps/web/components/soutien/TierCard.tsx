'use client';

// MR-1 tier cards, shared by the support page and the « Soutenir » chooser. Same tokens, two sizes:
// - TierCard: the support page's « Paliers & récompenses » card (price, subscriber count, perk list,
//   POPULAIRE, choose / owner controls);
// - TierOption: the redesign's chooser option (ŒUVRE « Bouton Soutenir », LECTEUR paywall tier box):
//   « 3 € / mois » + the tier name, one perk line, the chosen one red-outlined on --red-soft.
import { useState } from 'react';
import type { SupportTierDto } from '@encre-et-plume/shared';
import { formatEuros } from '../../lib/work';
import Parts from '../Parts';
import { ArrowUpIcon, CheckIcon } from '../icons';

/** « 3 € » (tier prices are whole euros). */
export const tierPrice = (cents: number) => `${formatEuros(cents)} €`;
const tierCount = (n: number) => `${n} soutien${n > 1 ? 's' : ''}`;

/** The chosen card's look (redesign: 1px --red outline on --red-soft), else the 1px --line card. */
export const chosenStyle = (chosen: boolean): React.CSSProperties => ({
  background: chosen ? 'var(--red-soft)' : 'var(--surface)',
  border: `1px solid ${chosen ? 'var(--red)' : 'var(--line)'}`,
  borderRadius: 4,
});

export function TierOption({
  tier,
  selected,
  onSelect,
}: {
  tier: SupportTierDto;
  selected: boolean;
  /** Absent: a static box (the paywall's tier). */
  onSelect?: () => void;
}) {
  const price = `${tierPrice(tier.priceCents)} / mois`;
  const body = (
    <>
      <b style={{ fontSize: 13, color: selected ? 'var(--red-text)' : 'var(--ink)' }}>
        <Parts lead items={[price, tier.name]} />
      </b>
      {tier.perks.length > 0 && <span style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.45 }}>{tier.perks.join(', ')}.</span>}
    </>
  );
  const box: React.CSSProperties = { ...chosenStyle(selected), padding: 11, display: 'flex', flexDirection: 'column', gap: 4, textAlign: 'left' };
  if (!onSelect) return <div style={box}>{body}</div>;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={`${tier.name}, ${price}${tier.popular ? ', populaire' : ''}`}
      style={{ ...box, width: '100%', minHeight: 44, cursor: 'pointer', font: 'inherit', color: 'inherit' }}
    >
      {body}
    </button>
  );
}

export function PerkList({ perks, label }: { perks: string[]; label: string }) {
  return (
    <ul aria-label={label} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
      {perks.map((perk, i) => (
        <li key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <CheckIcon size={13} style={{ color: 'var(--green-text)', flex: 'none', marginTop: 2 }} />
          <span>{perk}</span>
        </li>
      ))}
    </ul>
  );
}

export function TierCard({
  tier,
  selected,
  current,
  onChoose,
  owner,
}: {
  tier: SupportTierDto;
  selected: boolean;
  current: boolean;
  onChoose?: () => void;
  owner?: { onEdit: () => void; onMove?: (to: number) => void; index: number; last: boolean; onDelete: () => Promise<void> };
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const nameId = `ep-tier-${tier.id}`;
  const price = tierPrice(tier.priceCents);
  const highlighted = selected || current;

  return (
    <article
      aria-labelledby={nameId}
      style={{
        position: 'relative',
        ...chosenStyle(highlighted),
        padding: '18px 17px 15px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      {tier.popular && (
        <span
          style={{
            position: 'absolute',
            top: -9,
            left: 14,
            fontSize: 10,
            fontWeight: 700,
            letterSpacing: '.08em',
            background: 'var(--red)',
            color: '#fff',
            borderRadius: 4,
            padding: '2px 8px',
          }}
        >
          POPULAIRE
        </span>
      )}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 9 }}>
        <h3 id={nameId} style={{ margin: 0, fontSize: 16, fontWeight: 700, overflowWrap: 'anywhere' }}>
          {tier.name}
        </h3>
        <span style={{ marginLeft: 'auto', whiteSpace: 'nowrap', color: 'var(--red-text)' }}>
          <span style={{ fontFamily: 'var(--font-display)', fontSize: 24 }}>{price}</span>
          <span style={{ fontSize: 12, color: 'var(--muted2)', fontWeight: 700 }}> /mois</span>
        </span>
      </div>
      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted2)' }}>{tierCount(tier.subscriberCount)}</div>
      {tier.perks.length > 0 && <PerkList perks={tier.perks} label={`Récompenses du palier ${tier.name}`} />}

      <div style={{ marginTop: 'auto', paddingTop: 4, display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center' }}>
        {current && (
          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--red-text)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <CheckIcon size={12} />
            Votre palier
          </span>
        )}
        {onChoose && (
          <button
            type="button"
            onClick={onChoose}
            aria-pressed={selected}
            aria-label={`Choisir le palier ${tier.name}, ${price} par mois${tier.popular ? ', populaire' : ''}`}
            // Secondary even when chosen: the card's red outline marks the choice, « S'abonner » is the one red CTA.
            className="ep-btn-secondary"
            style={{ flex: 1, minHeight: 44, fontSize: 12, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
          >
            {selected && <CheckIcon size={12} />}
            {selected ? 'Choisi' : 'Choisir'}
          </button>
        )}
        {owner && !confirmDelete && (
          <>
            <button type="button" onClick={owner.onEdit} aria-label={`Modifier le palier ${tier.name}`} className="ep-btn-compact ep-btn-compact--secondary" style={{ minHeight: 36 }}>
              Modifier
            </button>
            {owner.onMove && owner.index > 0 && (
              <button type="button" onClick={() => owner.onMove?.(owner.index - 1)} aria-label={`Monter le palier ${tier.name}`} className="ep-btn-compact ep-btn-compact--secondary" style={{ minHeight: 36 }}>
                <ArrowUpIcon size={12} />
              </button>
            )}
            {owner.onMove && !owner.last && (
              <button type="button" onClick={() => owner.onMove?.(owner.index + 1)} aria-label={`Descendre le palier ${tier.name}`} className="ep-btn-compact ep-btn-compact--secondary" style={{ minHeight: 36 }}>
                <ArrowUpIcon size={12} style={{ transform: 'rotate(180deg)' }} />
              </button>
            )}
            <button type="button" onClick={() => setConfirmDelete(true)} className="ep-btn-danger-outline" style={{ marginLeft: 'auto', fontSize: 12, padding: '6px 12px', minHeight: 36 }}>
              Supprimer
            </button>
          </>
        )}
        {owner && confirmDelete && (
          <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--muted)' }}>
              {tier.subscriberCount > 0
                ? `${tier.subscriberCount} personne${tier.subscriberCount > 1 ? 's abonnées gardent leur' : ' abonnée garde son'} abonnement : le palier ne sera simplement plus proposé.`
                : 'Le palier ne sera plus proposé.'}
            </p>
            <div style={{ display: 'flex', gap: 7 }}>
              <button type="button" onClick={() => setConfirmDelete(false)} className="ep-btn-secondary" style={{ flex: 1, fontSize: 12, minHeight: 36 }}>
                Annuler
              </button>
              <button type="button" onClick={() => void owner.onDelete()} className="ep-btn-danger" style={{ flex: 1, fontSize: 12, minHeight: 36 }}>
                Supprimer le palier
              </button>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}
