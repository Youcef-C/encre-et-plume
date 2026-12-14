'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { ADMIN_SECTIONS } from '../../components/admin/sections';
import { useEffectiveRole } from '../../lib/role';

// The first section the current role may open (a maintainer has no Utilisateurs tab).
export default function AdminPage() {
  const router = useRouter();
  const { effectiveRole } = useEffectiveRole();
  const first = ADMIN_SECTIONS.find((s) => s.roles.includes(effectiveRole));
  useEffect(() => {
    if (first) router.replace(first.href);
  }, [first, router]);
  return null;
}
