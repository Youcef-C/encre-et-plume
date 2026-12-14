// AD-1: the admin console's sections, in tab order. THE one place to extend: each later admin story
// (AD-2 Signalements, AD-3 Comptes éditeurs, AD-4 Contenus, AD-7, AD-10, AD-12...) appends one entry
// here and adds its page under app/admin/<segment>/. `badge` is an optional pending-count hook.
export interface AdminSection {
  href: string;
  label: string;
}

export const ADMIN_SECTIONS: readonly AdminSection[] = [
  { href: '/admin/utilisateurs', label: 'Utilisateurs' },
  { href: '/admin/queues', label: "Files d'attente" },
];
