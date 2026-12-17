'use client';

// F-14 / F-18 / F-19 / DR-10 / MC-10: /parametres — the authenticated settings page.
// P14 redesign (Plateforme - Ecrans #p14): eyebrow + Anton title, a section rail, and the seven
// sections as flat cards (Anton head over a 2px ink rule, zebra rows). Every setting saves on change,
// so the redesign's header « Enregistrer » button has nothing to do and is not rendered.
// Redirects to /connexion when not logged in.

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useSession } from '../../lib/session';
import MesDonnees from '../../components/MesDonnees';
import PreferencesNotifications from '../../components/PreferencesNotifications';
import SupprimerCompteModal from '../../components/SupprimerCompteModal';
import SecurityIdentifiants from '../../components/security/SecurityIdentifiants';
import SecuritySessions from '../../components/security/SecuritySessions';
import SecurityTwoFactor from '../../components/security/SecurityTwoFactor';
import CookiesSettings from '../../components/settings/CookiesSettings';
import ConfidentialiteSettings from '../../components/settings/ConfidentialiteSettings';
import SettingsNav from '../../components/settings/SettingsNav';
import AdultContentSettings from '../../components/settings/AdultContentSettings';
import BlockedAccounts from '../../components/settings/BlockedAccounts';
import MaisonEditionSettings from '../../components/settings/MaisonEditionSettings';
import { CaretDownIcon } from '../../components/icons';
import '../../components/settings/settings.css';
import { useReadOnly } from '../../lib/viewAs';
import { VIEW_AS_READ_ONLY_MESSAGE, VIEW_AS_SECURITY_DATA_MESSAGE } from '@encre-et-plume/shared';

/** One collapsible section card. The open/closed caret is induced: the redesign draws the cards
 *  always open, but the sections stay collapsible (accordion driven by the rail). */
function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <details id={id} className="ep-set-card" open>
      <summary>
        <h2 id={`${id}-heading`}>{title}</h2>
        <CaretDownIcon size={14} className="ep-set-caret" />
      </summary>
      {children}
    </details>
  );
}

/** Task 25: while an admin views the site as someone, every control of the settings is disabled at once (a native
 *  disabled fieldset; `display: contents` keeps the layout). Links (« Voir ») still work. */
function ReadOnlyFieldset({ children }: { children: React.ReactNode }) {
  const { readOnly } = useReadOnly();
  if (!readOnly) return <>{children}</>;
  return (
    <fieldset disabled title={VIEW_AS_READ_ONLY_MESSAGE} style={{ display: 'contents', border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      {children}
    </fieldset>
  );
}

export default function ParametresPage() {
  const { account, loading } = useSession();
  const router = useRouter();
  const { readOnly } = useReadOnly();

  useEffect(() => {
    if (!loading && !account) {
      router.replace('/connexion');
    }
  }, [account, loading, router]);

  // Only the INITIAL session fetch shows the skeleton. A background refresh() (e.g. after the
  // Contenu-18+ birthdate update or a 2FA enable/disable) flips loading=true while `account` is
  // still present — gating on `loading` alone would unmount every section mid-action and discard
  // their local state (the "Date de naissance mise à jour." toast never rendered — see CI e2e).
  if (loading && !account) {
    return (
      <main aria-busy="true" className="ep-set">
        <div
          aria-hidden="true"
          className="ep-skeleton-delayed"
          style={{ height: 38, width: 220, background: 'var(--chip)', borderRadius: 4 }}
        />
      </main>
    );
  }

  if (!account) return null;

  return (
    <main className="ep-set">
      <div className="ep-set-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div className="ep-eyebrow">Compte › Paramètres</div>
          <h1 className="ep-page-title">Paramètres</h1>
        </div>
      </div>

      <div className="ep-set-body">
        <SettingsNav />

        <div className="ep-set-main">
          <ReadOnlyFieldset>
          <Section id="notifications" title="Préférences de notification">
            <PreferencesNotifications />
          </Section>

          {/* F-19 — DM-privacy control, governs MC-9 request routing */}
          <Section id="confidentialite" title="Confidentialité">
            <ConfidentialiteSettings />
          </Section>

          {/* F-19 — consent summary reuses F-13 useCookieConsent */}
          <Section id="cookies" title="Cookies">
            <CookiesSettings />
          </Section>

          {/* F-18 — e-mail, mot de passe, 2FA, sessions: one row each, in the redesign's order */}
          <Section id="securite" title="Sécurité">
            {/* Task 25: the person's sessions, IPs, browsers and pending e-mail are not shown in « Voir en tant que » (the API refuses them too). */}
            {readOnly ? (
              <div className="ep-set-row">
                <span className="ep-set-text">
                  <span className="ep-set-desc" role="status">{VIEW_AS_SECURITY_DATA_MESSAGE}</span>
                </span>
              </div>
            ) : (
              <>
                <SecurityIdentifiants />
                <SecurityTwoFactor />
                <SecuritySessions />
              </>
            )}
            {/* AD-10 */}
            <div className="ep-set-row">
              <span className="ep-set-text">
                <h3 className="ep-set-title">Mon activité</h3>
                <span className="ep-set-desc">Connexions, modifications et décisions enregistrées sur votre compte.</span>
              </span>
              <span className="ep-set-ctl">
                <Link href="/mon-activite" className="ep-btn-compact ep-btn-compact--secondary" style={{ textDecoration: 'none' }}>
                  Voir
                </Link>
              </span>
            </div>
          </Section>

          {/* DR-10 */}
          <Section id="contenu-adulte" title="Contenu 18+">
            <AdultContentSettings />
          </Section>

          {/* MC-10 */}
          <Section id="comptes-bloques" title="Comptes bloqués">
            <BlockedAccounts />
          </Section>

          {/* Task 26: a member asks for the publisher space (publishers and staff never ask). Not in the rail: member-only. */}
          {account.role === 'utilisateur' && (
            <Section id="maison-edition" title="Maison d'édition">
              <MaisonEditionSettings />
            </Section>
          )}

          {/* F-14 — export (RGPD art. 20) + deletion (art. 17) */}
          <Section id="mes-donnees" title="Mes données">
            <MesDonnees />
            {/* MR-7: « Mes paiements » (receipts, refund requests) lives on its own page, like « Mon activité ». */}
            <div className="ep-set-row">
              <span className="ep-set-text">
                <h3 className="ep-set-title">Mes paiements</h3>
                <span className="ep-set-desc">Vos reçus et vos demandes de remboursement.</span>
              </span>
              <span className="ep-set-ctl">
                <Link href="/mes-paiements" className="ep-btn-compact ep-btn-compact--secondary" style={{ textDecoration: 'none' }}>
                  Voir
                </Link>
              </span>
            </div>
            <div className="ep-set-row">
              <span className="ep-set-text">
                <b className="ep-set-title">Supprimer mon compte</b>
                <span className="ep-set-desc">
                  Définitive et irréversible, conformément à l&apos;article 17 du RGPD (droit à l&apos;effacement).
                </span>
              </span>
              <span className="ep-set-ctl">
                <SupprimerCompteModal />
              </span>
            </div>
          </Section>
          </ReadOnlyFieldset>
        </div>
      </div>
    </main>
  );
}
