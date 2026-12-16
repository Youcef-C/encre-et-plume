// The app follows the system light/dark setting (owner, 2026-12-13): no picker, data-theme="system",
// and globals.css applies the redesign's dark tokens under `prefers-color-scheme: dark`.
// The old F-6 picker suite (light/dark/system, account sync) lives in git history.
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ThemeProvider, useTheme } from '../lib/theme';

function ThemeConsumer() {
  const { theme, setTheme } = useTheme();
  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <button type="button" onClick={() => setTheme('dark')}>Sombre</button>
    </div>
  );
}

describe('ThemeProvider — follows the system setting', () => {
  it('always exposes theme "system"', () => {
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('theme').textContent).toBe('system');
  });

  it('pins data-theme="system" on the document element, whatever a stale cookie said', () => {
    document.documentElement.dataset.theme = 'dark';
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>,
    );
    expect(document.documentElement.dataset.theme).toBe('system');
  });

  it('setTheme is a no-op (there is no picker)', async () => {
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Sombre' }));
    expect(screen.getByTestId('theme').textContent).toBe('system');
  });

  it('the stylesheet swaps in the dark palette only under prefers-color-scheme: dark', () => {
    const css = readFileSync(join(__dirname, '../app/globals.css'), 'utf8');
    const dark = css.slice(css.indexOf('@media (prefers-color-scheme: dark)'));
    expect(dark).toMatch(/:root\[data-theme="system"\]\s*\{[^}]*--paper: #1b1b1d;/);
    expect(css).not.toMatch(/:root\[data-theme="dark"\]/);
  });

  it('the body paper is a quiet gradient from --paper to --paper-2, a second stop in each theme (owner 2026-12-17)', () => {
    const css = readFileSync(join(__dirname, '../app/globals.css'), 'utf8');
    const light = css.slice(css.indexOf(':root {'), css.indexOf('@media (prefers-color-scheme: dark)'));
    const dark = css.slice(css.indexOf('@media (prefers-color-scheme: dark)'));
    expect(light).toMatch(/--paper-2: #[0-9a-f]{6};/);
    expect(dark).toMatch(/:root\[data-theme="system"\]\s*\{[^}]*--paper-2: #[0-9a-f]{6};/);
    const body = [...css.matchAll(/\nbody \{[^}]*\}/g)].map((m) => m[0]).join('\n');
    expect(body).toMatch(/background-image: linear-gradient\([^)]*var\(--paper\)[^)]*var\(--paper-2\)\)/);
    expect(body).toMatch(/background-attachment: fixed/);
  });
});
