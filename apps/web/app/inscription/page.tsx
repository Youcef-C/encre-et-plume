import SignupForm from '../../components/SignupForm';
import GuestOnly from '../../components/GuestOnly';

// F-24 F5: private surface — never indexed.
export const metadata = { title: 'Inscription', robots: { index: false, follow: false } };

// Redesign P23: the « Créer un compte » card alone on the paper — « Déjà un compte ? Se connecter »
// lives in the minimal top bar (components/AuthBar, mode="inscription").
export default function InscriptionPage() {
  return (
    <GuestOnly>
      <SignupForm />
    </GuestOnly>
  );
}
