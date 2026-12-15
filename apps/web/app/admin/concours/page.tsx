import ContestsClient from '../../../components/espace-editeur/ContestsClient';

// AD-9: every contest, platform and editors'. The admin layout already gates /admin to staff.
export default function AdminContestsPage() {
  return <ContestsClient staff />;
}
