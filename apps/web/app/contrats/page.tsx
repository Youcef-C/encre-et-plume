import ContractsClient from '../../components/contrats/ContractsClient';

// F-24 F5: private surface, never indexed.
export const metadata = { title: 'Mes contrats', robots: { index: false, follow: false } };

// PE-4: the contract proposals addressed to the signed-in account (negotiate, sign, refuse).
export default function MyContractsPage() {
  return <ContractsClient side="talent" />;
}
