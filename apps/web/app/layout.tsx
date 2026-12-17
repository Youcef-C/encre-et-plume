import type { Metadata } from 'next';
import { Anton, Zen_Kaku_Gothic_New } from 'next/font/google';
import './globals.css';
import { SITE_URL } from '../lib/site';
import { SessionProvider, RoleSimulationProvider, UnreadProvider, MessagingProvider, ThemeProvider, CookieConsentProvider } from './providers';
import Header from '../components/Header';
import MessagingWidget from '../components/messaging/MessagingWidget';
import SalonDock from '../components/salon/SalonDock';
import HideInStudio from '../components/HideInStudio';
import { NavHistory } from '../lib/nav-history';
import RoleBanner from '../components/RoleBanner';
import ViewAsBanner from '../components/ViewAsBanner';
import SanctionBanner from '../components/SanctionBanner';
import LegalFooter from '../components/LegalFooter';
import CookieBanner from '../components/CookieBanner';
import Pageview from '../components/Pageview';
import ToastHost from '../components/ToastHost';
import CguReconsentModal from '../components/CguReconsentModal';

const anton = Anton({
  weight: '400',
  subsets: ['latin'],
  variable: '--font-display',
  display: 'swap',
});

const zenKaku = Zen_Kaku_Gothic_New({
  weight: ['400', '500', '700', '900'],
  subsets: ['latin'],
  variable: '--font-body',
  display: 'swap',
});

// F-24 FE-1: `metadataBase` is the prerequisite for every canonical, Open Graph and Twitter URL —
// without it Next resolves them relative and the tags are silently useless. Set NEXT_PUBLIC_SITE_URL
// to the deployed origin (see lib/site.ts for the localhost fallback).
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  // One title template for the whole site (owner 2026-12-14: no em dash, the tab title included).
  title: { default: 'Encre & Plume', template: '%s | Encre & Plume' },
  description: 'Plateforme française de collaboration manga',
  openGraph: { siteName: 'Encre & Plume', locale: 'fr_FR', type: 'website' },
};

// Theme follows the system light/dark setting (owner, 2026-12-13); no picker — globals.css swaps the
// redesign's dark tokens in under `prefers-color-scheme: dark` while data-theme="system".
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr" data-theme="system" className={`${anton.variable} ${zenKaku.variable}`}>
      <body>
        <SessionProvider>
          <ThemeProvider>
            <CookieConsentProvider>
              <UnreadProvider>
                <MessagingProvider>
                  <RoleSimulationProvider>
                    <NavHistory />
                    <Header />
                    <ViewAsBanner />
                    <RoleBanner />
                    <SanctionBanner />
                    <main>{children}</main>
                    <LegalFooter />
                    <CookieBanner />
                    {/* F-23: cookieless audience beacon — renders nothing, stores nothing. */}
                    <Pageview />
                    <ToastHost />
                    <CguReconsentModal />
                    <MessagingWidget />
                    <HideInStudio>
                      <SalonDock />
                    </HideInStudio>
                  </RoleSimulationProvider>
                </MessagingProvider>
              </UnreadProvider>
            </CookieConsentProvider>
          </ThemeProvider>
        </SessionProvider>
      </body>
    </html>
  );
}
