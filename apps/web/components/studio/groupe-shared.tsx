// Studio 5B « Qui fait quoi » + 5D « Ce que chacun peut » — what both screens read off a group member.
//
// The redesign speaks in « rôles » (Fondation / Scénario / Dessin / Lettrage / Lecture seule); the data
// model (CS-10) has a craft credit (`WorkCreator.role`), leadership (`groupRole`) and permission toggles
// (`ecriture`, `corrections`, `fusion`; CS-19: without `fusion` a version is only PROPOSED, and the crafts'
// default toggles do not include it, so leadership is who integrates). The mapping lives HERE:
//   Fondation      = the project owner (unique; cannot be removed)
//   Scénario / Dessin / Lettrage = the craft credit, with the default toggles (écriture + corrections)
//   Lecture seule  = a non-leader holding neither écriture nor corrections
import type { GroupMemberDto, ProjectCreatorRole } from '@encre-et-plume/shared';
import { DEFAULT_MEMBER_PERMISSIONS } from '@encre-et-plume/shared';

export const CRAFT_LABEL: Record<string, string> = {
  scenariste: 'Scénario',
  dessinateur: 'Dessin',
  lettreur: 'Lettrage',
};
export const craftLabel = (role: string | null | undefined) => (role ? (CRAFT_LABEL[role] ?? role) : '–');

/** The four entries of the « Rôle » menu, in the redesign's order. */
export const ROLE_CHOICES: { key: ProjectCreatorRole | 'lecture'; label: string }[] = [
  { key: 'scenariste', label: 'Scénario' },
  { key: 'dessinateur', label: 'Dessin' },
  { key: 'lettreur', label: 'Lettrage' },
  { key: 'lecture', label: 'Lecture seule' },
];

export const isLead = (m: GroupMemberDto) => m.isOwner || m.groupRole === 'leader' || m.groupRole === 'coleader';

/** No content right at all — the redesign's « Lecture seule ». Leaders hold every right implicitly. */
export const isReadOnly = (m: GroupMemberDto) =>
  !isLead(m) && !m.effectivePermissions.includes('ecriture') && !m.effectivePermissions.includes('corrections');

/** The « Rôle » menu key a member currently matches. */
export const roleKey = (m: GroupMemberDto): ProjectCreatorRole | 'lecture' =>
  isReadOnly(m) ? 'lecture' : ((m.creatorRole in CRAFT_LABEL ? m.creatorRole : 'scenariste') as ProjectCreatorRole);

/** PATCH /members/:id body for a « Rôle » menu pick. A craft pick restores the default toggles when
 *  the member was read-only; « Lecture seule » clears them (the craft credit stays). */
export function rolePatch(m: GroupMemberDto, key: ProjectCreatorRole | 'lecture') {
  if (key === 'lecture') return { permissions: [] };
  return isReadOnly(m) ? { creatorRole: key, permissions: [...DEFAULT_MEMBER_PERMISSIONS] } : { creatorRole: key };
}

/** ROLE cell: main line + the muted « ＋ … » second line. */
export function roleLines(m: GroupMemberDto): { main: string; sub: string | null } {
  const craft = craftLabel(m.creatorRole);
  if (m.isOwner) return { main: 'Fondation', sub: `＋ ${craft.toLowerCase()}` };
  if (m.groupRole === 'leader') return { main: craft, sub: '＋ responsable de groupe' };
  if (m.groupRole === 'coleader') return { main: craft, sub: '＋ co-responsable' };
  return { main: isReadOnly(m) ? 'Lecture seule' : craft, sub: null };
}

/** PEUT cell — derived from the rights the server actually enforces, never from the role name. */
export function canLine(m: GroupMemberDto): { text: string; conditional: boolean } {
  if (isLead(m)) return { text: 'Tout, y compris gérer le groupe', conditional: false };
  const write = m.effectivePermissions.includes('ecriture');
  const correct = m.effectivePermissions.includes('corrections');
  if (write) return { text: correct ? 'Écrire, déposer, corriger, valider' : 'Écrire, déposer, valider', conditional: true };
  if (correct) return { text: 'Lire, corriger', conditional: false };
  return { text: 'Lire, relancer', conditional: false };
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** Halftone dot disc (redesign avatar) — the real picture when the account has one. */
export function MemberAvatar({ avatar, size = 34 }: { avatar: string | null; size?: number }) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        flex: '0 0 auto',
        ...(avatar
          ? { background: `center/cover url(${avatar})` }
          : {
              backgroundColor: 'var(--chip)',
              backgroundImage: 'radial-gradient(var(--ink) 1.3px,transparent 1.4px)',
              backgroundSize: '5px 5px',
            }),
      }}
    />
  );
}

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const daysAgo = (iso: string, now: Date) => Math.round((startOfDay(now) - startOfDay(new Date(iso))) / DAY);

/** VU column: « en ligne », « il y a 20 min », « il y a 2 h », « hier », « 3 j ». */
export function seenLabel(p: { online: boolean; lastSeen: string | null } | undefined, now = new Date()): string {
  if (!p) return '–';
  if (p.online) return 'en ligne';
  if (!p.lastSeen) return '–';
  const min = Math.max(1, Math.round((now.getTime() - new Date(p.lastSeen).getTime()) / 60_000));
  if (min < 60) return `il y a ${min} min`;
  const days = daysAgo(p.lastSeen, now);
  if (days === 0) return `il y a ${Math.round(min / 60)} h`;
  if (days === 1) return 'hier';
  return `${days} j`;
}

/** Invitee VU cell: « invitation hier », « invitation il y a 2 j ». */
export function invitedLabel(iso: string, now = new Date()): string {
  const days = daysAgo(iso, now);
  return `invitation ${days <= 0 ? 'aujourd’hui' : days === 1 ? 'hier' : `il y a ${days} j`}`;
}

/** Activity / history stamp: « 09:14 » today, « Hier », « Lun. » this week, else « 28 août ». */
export function whenLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = daysAgo(iso, now);
  if (days <= 0) return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (days === 1) return 'Hier';
  if (days < 7) {
    const w = d.toLocaleDateString('fr-FR', { weekday: 'short' });
    return w.charAt(0).toUpperCase() + w.slice(1);
  }
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}
