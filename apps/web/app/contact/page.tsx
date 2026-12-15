// F-21: "Aide & contact" — public support/contact page (reachable signed out).
import type { Metadata } from 'next';
import ContactClient from '../../components/contact/ContactClient';

export const metadata: Metadata = {
  title: 'Aide & contact',
  description:
    'Contactez l’équipe Encre & Plume : question, problème de compte ou signalement de bug.',
};

export default function ContactPage() {
  return <ContactClient />;
}
