// F-14: /compte-supprime — public landing after successful account deletion.
// Redesign P23, short state « Compte supprimé ».
import Link from 'next/link';
import AuthCard from '../../components/auth/AuthCard';

// F-24 F5: private surface — never indexed.
export const metadata = { robots: { index: false, follow: false } };

export default function CompteSupprimePage() {
  return (
    <main>
      <AuthCard state title="Compte supprimé">
        {/* Deviation: the redesign's « Vos œuvres publiées restent en ligne au nom du groupe » is not
            promised — the fate of a sole author's published works is still an open F-14 decision —
            so the second sentence stays the factual RGPD one. */}
        <p className="ep-auth-text">
          Votre compte a été supprimé. Vos données ont été effacées conformément au RGPD. Merci d&apos;avoir utilisé
          Encre &amp; Plume.
        </p>
        <Link href="/" className="ep-btn-primary ep-auth-submit">
          Retour à l&apos;accueil
        </Link>
      </AuthCard>
    </main>
  );
}
