import { Sun, Moon } from 'lucide-react';
import { useTheme } from '../../contexts/ThemeContext';

/**
 * Page heading. `description` is one plain sentence about the page; `actions` sits on the right.
 */
export function Header({ title, description, actions }) {
  const { theme, toggleTheme } = useTheme();

  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
      <div className="min-w-0 pl-12 md:pl-0">
        <h1 className="truncate text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      <div className="flex items-center gap-2">
        {actions}
        <button
          type="button"
          onClick={toggleTheme}
          className="btn btn-secondary px-2.5"
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
        >
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </div>
    </header>
  );
}
