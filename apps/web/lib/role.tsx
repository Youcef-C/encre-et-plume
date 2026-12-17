'use client';

// Demo role simulation (F-2). The real change is PATCH /accounts/:id/role; the API never trusts this.
import { createContext, useContext, useState, type ReactNode } from 'react';
import type { AccountSummary, UserRole } from '@encre-et-plume/shared';
import { useSession } from './session';

/** The client-side role switcher is a demo convenience: on in `next dev` and tests, off in every built
 *  deploy unless the build sets NEXT_PUBLIC_DEMO_ROLES=1 (CI's e2e build does). Read at call time so
 *  tests can stub it; Next still inlines both vars at build time. */
export function demoRolesEnabled(): boolean {
  const flag = process.env.NEXT_PUBLIC_DEMO_ROLES;
  return flag ? flag === '1' : process.env.NODE_ENV !== 'production';
}

/** F-2: may this session reach the staff space that needs `required` (one role, or any of a list)? An admin reaches every one
 *  (Task 22: admins hold every staff power, like the API's RolesGuard). Editor spaces also need the admin-set verified flag
 *  (AD-3); a simulated editor skips it, which only a demo build allows. */
export function canReach(required: UserRole | readonly UserRole[], effectiveRole: UserRole, account: AccountSummary | null): boolean {
  const allowed: readonly UserRole[] = typeof required === 'string' ? [required] : required;
  if (!account || (effectiveRole !== 'admin' && !allowed.includes(effectiveRole))) return false;
  return effectiveRole !== 'editor' || effectiveRole !== account.role || account.verified === true;
}

/** Task 26: /espace-editeur shows the request form instead of the space (EditorGate) to a member or an unverified
 *  publisher, on their own role (a simulated one keeps the plain gate). */
export function asksEditorSpace(effectiveRole: UserRole, account: AccountSummary): boolean {
  return effectiveRole === account.role && (account.role === 'utilisateur' || (account.role === 'editor' && account.verified !== true));
}

/** Where /espace-editeur leads somewhere (EditorGate): a visitor (login), the request form, or the space itself. The
 *  moderation gets a 404 there, so a link to it is not shown to them. */
export function opensEditorSpace(effectiveRole: UserRole, account: AccountSummary | null): boolean {
  return !account || asksEditorSpace(effectiveRole, account) || canReach('editor', effectiveRole, account);
}

/** Gender-neutral role labels (inclusive-writing rule); the stored keys stay the F-2 values. */
export const ROLE_LABELS: Record<UserRole, string> = {
  utilisateur: 'Membre',
  maintainer: 'Modération',
  editor: 'Édition',
  admin: 'Admin',
};

interface RoleSimCtx {
  effectiveRole: UserRole;
  /** The demo simulation in force, null when none (always null when the switcher is off). */
  simulatedRole: UserRole | null;
  setSimulatedRole: (role: UserRole | null) => void;
}

const RoleSimContext = createContext<RoleSimCtx>({
  effectiveRole: 'utilisateur',
  simulatedRole: null,
  setSimulatedRole: () => {},
});

export function RoleSimulationProvider({ children }: { children: ReactNode }) {
  const { account } = useSession();
  const [simulated, setSimulatedRole] = useState<UserRole | null>(null);
  // Task 25: never while an admin views the site as someone (they see exactly that person's role).
  const simulatedRole = (demoRolesEnabled() && !account?.viewAs && simulated) || null;
  const effectiveRole: UserRole = simulatedRole || account?.role || 'utilisateur';

  return (
    <RoleSimContext.Provider value={{ effectiveRole, simulatedRole, setSimulatedRole }}>
      {children}
    </RoleSimContext.Provider>
  );
}

export const useEffectiveRole = () => useContext(RoleSimContext);

/** Task 24: staff controls on public pages (the moderation band, the sanction entry points, the work page « Édition »
 *  section) follow the viewed role. `can(required)` holds only when BOTH the account's own role and the viewed one reach
 *  it: a simulated role hides a control, never reveals one the account lacks (a real publisher never sees moderation).
 *  Takes the page's account, so outside the provider the account's role decides. The API stays the authority. */
export function useStaffView(account: AccountSummary | null) {
  const { simulatedRole } = useEffectiveRole();
  const own = account?.role ?? 'utilisateur';
  return (required: UserRole | readonly UserRole[]) => canReach(required, own, account) && canReach(required, simulatedRole ?? own, account);
}
