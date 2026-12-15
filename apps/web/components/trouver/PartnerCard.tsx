'use client';

// MC-1 — partner card, replica of the redesign P4 card: a 4/3 cover (the first portfolio piece, else
// the hatch), avatar + name (→ profile, F-3) + role, location / availability / tag chips, then
// "Contacter" (opens the Contacter dialog) and a "⋯" menu (Voir le profil, Proposer une
// collaboration → MC-3 invite, Partager le profil).
import { useState } from 'react';
import Link from 'next/link';
import { PARTNER_AVAILABILITIES, type PartnerCard as PartnerCardData } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { ROLE_LABEL } from '../../lib/calls';
import { AvatarFallback } from '../AccountMenu';
import OverflowMenu, { MenuItem } from '../OverflowMenu';
import ContactModal from './ContactModal';

const AVAILABILITY_LABEL = Object.fromEntries(PARTNER_AVAILABILITIES.map((a) => [a.key, a.fr])) as Record<
  PartnerCardData['availability'],
  string
>;

const chip: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  background: 'var(--chip)',
  borderRadius: 4,
  padding: '4px 8px',
};

const separator = <div role="separator" style={{ height: 1, background: 'var(--line)', margin: '5px 0' }} />;

/** Avatar disc — the photo when set, else the redesign's halftone dot disc. */
export function PersonAvatar({ url, name, size }: { url: string | null; name: string; size: number }) {
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt=""
      width={size}
      height={size}
      style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover', flex: 'none' }}
    />
  ) : (
    <AvatarFallback name={name} size={size} />
  );
}

export default function PartnerCard({
  partner,
  onProposer,
}: {
  partner: PartnerCardData;
  onProposer: (partner: PartnerCardData) => void;
}) {
  const [contacting, setContacting] = useState(false);
  const [copied, setCopied] = useState(false);
  const { userId, name, slug, role, location, avatarUrl, portfolioThumbs, genreTags, styleTags, availability } = partner;
  const thumb = portfolioThumbs[0];
  const chips = [location, AVAILABILITY_LABEL[availability], ...genreTags, ...styleTags].filter(
    (c): c is string => !!c,
  );

  async function share() {
    const url = `${window.location.origin}/${slug}`;
    if (navigator.share) {
      await navigator.share({ title: name, url }).catch(() => {});
      return;
    }
    await navigator.clipboard?.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <li
      className="trv-card"
      style={{
        listStyle: 'none',
        background: 'var(--surface)',
        borderRadius: 4,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        minWidth: 0,
      }}
    >
      {thumb ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={thumb}
          alt={`Extrait du portfolio de ${name}`}
          className="trv-cover"
          style={{ display: 'block', width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', border: '1px solid var(--line)' }}
        />
      ) : (
        <div
          aria-hidden="true"
          className="trv-cover"
          style={{ aspectRatio: '4 / 3', border: '1px solid var(--line)', ...coverStyle(slug, null) }}
        />
      )}

      <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <PersonAvatar url={avatarUrl} name={name} size={26} />
          <span style={{ minWidth: 0 }}>
            <Link
              href={`/${slug}`}
              aria-label={`Profil de ${name}`}
              style={{
                display: 'block',
                fontSize: 13,
                fontWeight: 700,
                color: 'var(--ink)',
                textDecoration: 'none',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {name}
            </Link>
            <span style={{ fontSize: 11, color: 'var(--muted2)' }}>{ROLE_LABEL[role]}</span>
          </span>
        </div>

        {chips.length > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {chips.map((c) => (
              <span key={c} style={chip}>
                {c}
              </span>
            ))}
          </div>
        )}

        <div className="trv-card-actions" style={{ display: 'flex', gap: 6, marginTop: 'auto' }}>
          <button
            type="button"
            onClick={() => setContacting(true)}
            aria-label={`Contacter ${name}`}
            className="ep-btn-dark"
            style={{ flex: 1, fontSize: 11, padding: 7 }}
          >
            Contacter
          </button>
          <OverflowMenu
            label={`Actions pour ${name}`}
            width={250}
            triggerStyle={{ minWidth: 32, minHeight: 30, fontSize: 11, fontWeight: 700, padding: '0 9px' }}
          >
            {(close) => (
              <>
                <Link
                  href={`/${slug}`}
                  role="menuitem"
                  onClick={close}
                  className="ep-menu-item"
                  style={{ display: 'block', padding: '8px 13px', fontSize: 13, textDecoration: 'none' }}
                >
                  Voir le profil
                </Link>
                <MenuItem
                  ariaLabel={`Proposer une collaboration à ${name}`}
                  onClick={() => {
                    close();
                    onProposer(partner);
                  }}
                >
                  Proposer une collaboration
                </MenuItem>
                {separator}
                <MenuItem
                  onClick={() => {
                    close();
                    void share();
                  }}
                >
                  Partager le profil
                </MenuItem>
              </>
            )}
          </OverflowMenu>
        </div>
        {copied && (
          <span role="status" style={{ fontSize: 11, color: 'var(--muted)' }}>
            Lien du profil copié.
          </span>
        )}
      </div>

      {contacting && <ContactModal userId={userId} name={name} onClose={() => setContacting(false)} />}
    </li>
  );
}
