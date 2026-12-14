'use client';

// F-13: CNIL-compliant cookie banner.
// - Fixed bottom bar, non-focus-stealing (aria-modal="false"), keyboard-reachable.
// - Equal prominence: accept/refuse same class; Personnaliser for granular control.
// - Never covers the full mobile viewport.
// P14 redesign (« bannière de consentement en bas de page »): the near-black bar (--bar in both
// themes), text left, Personnaliser / Tout refuser / Tout accepter right. Deviations kept on purpose:
// « Tout refuser » keeps the SAME red class as « Tout accepter » (CNIL equal prominence — the drawing
// outlines it), and the copy stays the current text (the drawn one presents audience measurement as
// consent-based, which F-23 made false: it is cookieless and exempt).

import { useState } from 'react';
import { useCookieConsent } from '../lib/cookie-consent';
import OnBrandCheckbox from './form/OnBrandCheckbox';
import './CookieBanner.css';

export default function CookieBanner() {
  const { isOpen, save } = useCookieConsent();
  const [showPanel, setShowPanel] = useState(false);
  const [thirdParty, setThirdParty] = useState(false);

  if (!isOpen) return null;

  // F-23 (B-3): audience measurement is cookieless and exempt from consent — it gets no checkbox
  // here. `consent.audience` is still written so the seam survives for a future real tracker.
  const acceptAll = () => save({ audience: true, thirdParty: true });
  const refuseAll = () => save({ audience: false, thirdParty: false });
  const saveCustom = () => save({ audience: false, thirdParty });

  return (
    <div role="dialog" aria-modal="false" aria-label="Gestion des cookies" className="ep-cookiebar">
      <div className="ep-cookiebar-row">
        <p className="ep-cookiebar-text">
          Encre &amp; Plume utilise des cookies pour améliorer votre expérience.{' '}
          <b>Les cookies essentiels sont nécessaires au fonctionnement du site.</b>
        </p>

        {/* Action buttons — equal prominence (same className) */}
        <div className="ep-cookiebar-actions">
          <button
            type="button"
            onClick={() => setShowPanel((v) => !v)}
            aria-expanded={showPanel}
            className="ep-cookiebar-ghost"
          >
            Personnaliser
          </button>
          <button type="button" onClick={refuseAll} className="ep-btn-primary">
            Tout refuser
          </button>
          <button type="button" onClick={acceptAll} className="ep-btn-primary">
            Tout accepter
          </button>
        </div>
      </div>

      {/* Personalize panel — a light card inside the bar so the shared controls read in both themes. */}
      {showPanel && (
        <div className="ep-cookiebar-panel">
          {/* Essentiels — always on */}
          <OnBrandCheckbox
            checked
            disabled
            aria-label="Essentiels"
            label={
              <>
                <span style={{ fontWeight: 700 }}>Essentiels</span>
                <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--muted)', marginLeft: 8 }}>
                  toujours actifs
                </span>
              </>
            }
          />

          {/* Contenus tiers */}
          <OnBrandCheckbox
            checked={thirdParty}
            onChange={(e) => setThirdParty(e.target.checked)}
            label="Contenus tiers"
          />

          <button type="button" onClick={saveCustom} className="ep-btn-secondary" style={{ alignSelf: 'flex-start' }}>
            Enregistrer mes choix
          </button>
        </div>
      )}
    </div>
  );
}
