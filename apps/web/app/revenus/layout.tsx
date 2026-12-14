// MR-5 « Revenus »: the header, summary line and tab row every tab shares (private, never indexed).
import type { ReactNode } from 'react';
import RevenusShell from '../../components/revenus/RevenusShell';

export const metadata = { robots: { index: false, follow: false } };

export default function RevenusLayout({ children }: { children: ReactNode }) {
  return <RevenusShell>{children}</RevenusShell>;
}
