// AD-1: the admin console's sections, in tab order. THE one place to extend: each later admin story
// (AD-3 Comptes éditeurs, AD-4 Contenus, AD-7, AD-10, AD-12...) appends one entry here and adds its
// page under app/admin/<segment>/. `roles` = who sees (and may open) the section: moderation sections
// are open to the rédaction staff too, role management and queue health stay admin-only (the API
// enforces the same split). `badge` names a pending-count source shown beside the label.
import type { UserRole } from '@encre-et-plume/shared';

export interface AdminSection {
  href: string;
  label: string;
  roles: readonly UserRole[];
  badge?: 'reports' | 'editors' | 'contests';
  /** Where a badged item links: the queue the badge counts (the active-section match still uses `href`). */
  queueHref?: string;
}

export const ADMIN_SECTIONS: readonly AdminSection[] = [
  { href: '/admin/signalements', label: 'Signalements', roles: ['admin', 'maintainer'], badge: 'reports', queueHref: '/admin/signalements?status=a_traiter' },
  { href: '/admin/assistance', label: 'Assistance', roles: ['admin', 'maintainer'] },
  { href: '/admin/appels', label: 'Appels de sanctions', roles: ['admin', 'maintainer'] },
  { href: '/admin/contenus', label: 'Contenus', roles: ['admin', 'maintainer'] },
  { href: '/admin/concours', label: 'Concours', roles: ['admin', 'maintainer'], badge: 'contests', queueHref: '/admin/concours?state=pending' }, // AD-9: awaiting approval
  { href: '/admin/articles', label: 'Actualités', roles: ['admin', 'maintainer'] },
  { href: '/admin/journal', label: "Journal d'activité", roles: ['admin', 'maintainer'] }, // AD-10
  { href: '/admin/messages', label: 'Surveillance des messages', roles: ['admin', 'maintainer'] }, // AD-11
  { href: '/admin/comptes-editeurs', label: 'Comptes éditeurs', roles: ['admin'], badge: 'editors', queueHref: '/admin/comptes-editeurs?status=pending' },
  { href: '/admin/utilisateurs', label: 'Utilisateurs', roles: ['admin'] },
  { href: '/admin/statistiques', label: 'Statistiques', roles: ['admin'] },
  { href: '/admin/finances', label: 'Finances', roles: ['admin'] }, // AD-12: financial data stays the admin's
  { href: '/admin/queues', label: "Files d'attente", roles: ['admin'] },
];
