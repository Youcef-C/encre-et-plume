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

/** Gender-neutral role labels (inclusive-writing rule); the stored keys stay the F-2 values. */
export const ROLE_LABELS: Record<UserRole, string> = {
  utilisateur: 'Membre',
  maintainer: 'Modération',
  editor: 'Édition',
  admin: 'Admin',
};

interface RoleSimCtx {
  effectiveRole: UserRole;
  setSimulatedRole: (role: UserRole | null) => void;
}

const RoleSimContext = createContext<RoleSimCtx>({
  effectiveRole: 'utilisateur',
  setSimulatedRole: () => {},
});

export function RoleSimulationProvider({ children }: { children: ReactNode }) {
  const { account } = useSession();
  const [simulatedRole, setSimulatedRole] = useState<UserRole | null>(null);
  const effectiveRole: UserRole = (demoRolesEnabled() && simulatedRole) || account?.role || 'utilisateur';

  return (
    <RoleSimContext.Provider value={{ effectiveRole, setSimulatedRole }}>
      {children}
    </RoleSimContext.Provider>
  );
}

export const useEffectiveRole = () => useContext(RoleSimContext);
