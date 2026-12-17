'use client';

// Task 23: which side panel a staff space shows, per the viewer's role. The moderation space is ONE place: its desk
// (/espace-redaction, « Accueil ») and the /admin sections a maintainer may open share the same panel, so a maintainer
// who follows « Signalements » keeps it. An admin's panel lists the other spaces; theirs lead back to the admin panel.
// The eyebrow is the space's name in the account menu (« Panneau admin », « Espace modération », « Espace édition »: inclusive,
// so the publisher space is not « Espace éditeur »), the h1 its domain; the cross-space links reuse those menu labels.
import type { ReactNode } from 'react';
import type { UserRole } from '@encre-et-plume/shared';
import { useEffectiveRole } from '../../lib/role';
import { ADMIN_SECTIONS } from '../admin/sections';
import StaffShell, { type StaffLink, type StaffSection } from './StaffShell';

export type StaffSpace = 'admin' | 'moderation' | 'editor';

const MODERATION_SECTIONS: readonly StaffSection[] = [
  { href: '/espace-redaction', label: 'Accueil' },
  ...ADMIN_SECTIONS.filter((s) => s.roles.includes('maintainer')),
];
const EDITOR_SECTIONS: readonly StaffSection[] = [
  { href: '/espace-editeur', label: "Vue d'ensemble" },
  { href: '/espace-editeur/talents', label: 'Talents' },
  { href: '/espace-editeur/shortlist', label: 'Shortlist' },
  { href: '/espace-editeur/tendances', label: 'Tendances' },
  { href: '/espace-editeur/concours', label: 'Concours' },
  { href: '/espace-editeur/actualites', label: 'Actualités' },
  { href: '/espace-editeur/contrats', label: 'Contrats' },
  { href: '/espace-editeur/maison', label: 'Ma maison' }, // Task 35
];
const OTHER_SPACES: readonly StaffLink[] = [
  { href: '/espace-editeur', label: 'Espace édition' },
  { href: '/espace-redaction', label: 'Espace modération' },
];
const BACK_TO_ADMIN: readonly StaffLink[] = [{ href: '/admin', label: "Retour à l'administration" }];

function staffPanel(space: StaffSpace, role: UserRole) {
  const back = role === 'admin' ? BACK_TO_ADMIN : [];
  if (space === 'editor') return { eyebrow: 'Espace édition', title: 'Édition', navLabel: 'Sections de l’espace édition', sections: EDITOR_SECTIONS, extraLinks: back };
  if (space === 'admin' && role === 'admin') {
    return { eyebrow: 'Panneau admin', title: 'Administration', navLabel: 'Sections de l’administration', sections: ADMIN_SECTIONS, extraLinks: OTHER_SPACES };
  }
  // The moderation desk, and /admin for a maintainer (whose sections the server already limits to moderation).
  return { eyebrow: 'Espace modération', title: 'Modération', navLabel: 'Sections de la modération', sections: MODERATION_SECTIONS, extraLinks: back };
}

export default function StaffSpaceShell({ space, children }: { space: StaffSpace; children: ReactNode }) {
  const { effectiveRole } = useEffectiveRole();
  return <StaffShell {...staffPanel(space, effectiveRole)}>{children}</StaffShell>;
}
