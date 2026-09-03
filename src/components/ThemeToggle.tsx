/**
 * ThemeToggle — Phase 0 minimal version: plain button, localStorage, and a
 * data-theme attribute on <html> (index.css defines both palettes off that
 * attribute). No next-themes / shadcn dropdown yet — cad-ui/CLAUDE.md
 * forbids next-themes inside the shared package itself, and this app-local
 * version keeps Phase 0 dependency-light. Revisit once real UI polish work
 * starts (PROGRESS.md Phase 2+).
 */
import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

type Theme = 'light' | 'dark';

function getInitialTheme(): Theme {
  const stored = localStorage.getItem('theme');
  if (stored === 'light' || stored === 'dark') return stored;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
  }, [theme]);

  return (
    <button
      type="button"
      onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
      className="inline-flex items-center justify-center w-9 h-9 rounded-md border border-border bg-card hover:bg-secondary transition-colors"
      aria-label="Toggle theme"
    >
      {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
    </button>
  );
}
