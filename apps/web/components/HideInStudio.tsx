'use client';

// Renders its children everywhere except inside the Studio (/projets, /projet/*), whose redesign has
// its own chrome and no floating site widgets.
import { usePathname } from 'next/navigation';
import { hidesSiteChrome } from '../lib/studio';

export default function HideInStudio({ children }: { children: React.ReactNode }) {
  return hidesSiteChrome(usePathname()) ? null : <>{children}</>;
}
