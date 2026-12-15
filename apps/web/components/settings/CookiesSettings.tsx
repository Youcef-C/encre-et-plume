'use client';

// F-19: "Cookies" section — consent summary per category (F-13) + reopen the F-13 banner.
// P14 redesign rows: Nécessaires (fact), Mesure d’audience, the consent-gated category, « Revoir la
// bannière de consentement » → Rouvrir.
// F-23 (B-3): audience measurement is cookieless and exempt from consent, so its row states a
// fact instead of a switch. `consent.audience` stays in the seam but is deliberately not read
// here — it never changes, and rendering it read « Désactivés » while measurement was running.
// The redesign's « Personnalisation » row has no backing category; the real consent-gated one,
// « Contenus tiers », takes its place and its switch writes the same consent the banner does.

import { useCookieConsent } from '../../lib/cookie-consent';
import OnBrandSwitch from '../form/OnBrandSwitch';

export default function CookiesSettings() {
  const { consent, save, reopen } = useCookieConsent();
  const thirdPartyOn = consent?.thirdParty ?? false;

  return (
    <>
      <div className="ep-set-row">
        <span className="ep-set-text">
          <b className="ep-set-title">Nécessaires</b>
          <span className="ep-set-desc">Connexion, sécurité, préférences d’affichage</span>
        </span>
        <span className="ep-set-ctl">
          <span className="ep-set-fact">Toujours actifs</span>
        </span>
      </div>
      <div className="ep-set-row">
        <span className="ep-set-text">
          <b className="ep-set-title">Mesure d’audience</b>
          <span className="ep-set-desc">
            Sans cookie, toujours active : aucun identifiant n’est stocké sur votre appareil.{' '}
            <a
              href="/confidentialite"
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: 'var(--red-text)', fontWeight: 700 }}
            >
              Article 9 bis de la politique de confidentialité
            </a>
          </span>
        </span>
      </div>
      <div className="ep-set-row">
        <span className="ep-set-text">
          <b className="ep-set-title">Contenus tiers</b>
          <span className="ep-set-desc">{thirdPartyOn ? 'Activés' : 'Désactivés'}</span>
        </span>
        <span className="ep-set-ctl">
          <OnBrandSwitch
            label="Contenus tiers"
            checked={thirdPartyOn}
            onChange={(next) => save({ audience: consent?.audience ?? false, thirdParty: next })}
            hideLabel
          />
        </span>
      </div>
      <div className="ep-set-row">
        <span className="ep-set-text">
          <b className="ep-set-title">Revoir la bannière de consentement</b>
        </span>
        <span className="ep-set-ctl">
          <button type="button" onClick={reopen} className="ep-btn-compact ep-btn-compact--secondary">
            Rouvrir
          </button>
        </span>
      </div>
    </>
  );
}
