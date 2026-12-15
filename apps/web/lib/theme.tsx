'use client';

import { createContext, useContext, useEffect } from 'react';
import type { ThemePreference } from '@encre-et-plume/shared';

interface ThemeCtx {
  theme: ThemePreference;
  setTheme: (t: ThemePreference) => void;
}

export const ThemeContext = createContext<ThemeCtx>({
  theme: 'system',
  setTheme: () => {},
});

// The app follows the system light/dark setting (owner, 2026-12-13). There is no picker: the redesign
// draws none. The old picker (light/dark/system, account sync) lives in git history (F-6 / F-19).
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    // Pin "system" even if a stale ep_theme cookie or account preference says otherwise.
    document.documentElement.dataset.theme = 'system';
  }, []);

  return (
    <ThemeContext.Provider value={{ theme: 'system', setTheme: () => {} }}>
      {children}
    </ThemeContext.Provider>
  );
}

export const useTheme = () => useContext(ThemeContext);
