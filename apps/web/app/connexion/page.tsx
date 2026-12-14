import LoginForm from '../../components/LoginForm';
import GuestOnly from '../../components/GuestOnly';

// F-24 F5: private surface — never indexed.
export const metadata = { title: 'Connexion', robots: { index: false, follow: false } };

// Redesign P23: the « Se connecter » card alone on the paper — the « Pas encore de compte ? S'inscrire »
// link lives in the minimal top bar (components/AuthBar, mode="connexion").
export default function ConnexionPage() {
  return (
    <GuestOnly>
      <LoginForm />
    </GuestOnly>
  );
}
