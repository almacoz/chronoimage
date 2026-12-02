import { useState } from 'react';

export type Theme = 'default' | 'smalltalk';

function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'smalltalk' ? 'smalltalk' : 'default';
}

/**
 * Switches between the default theme and the Smalltalk-80 homage. The theme
 * is only a data-theme attribute on <html> (set before first paint by
 * index.html from ?theme=smalltalk); this keeps the URL in step so a reload
 * or a shared link shows the same theme.
 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(currentTheme);
  const toggle = () => {
    const next: Theme = theme === 'smalltalk' ? 'default' : 'smalltalk';
    const url = new URL(location.href);
    if (next === 'smalltalk') {
      document.documentElement.dataset.theme = 'smalltalk';
      url.searchParams.set('theme', 'smalltalk');
    } else {
      delete document.documentElement.dataset.theme;
      url.searchParams.delete('theme');
    }
    history.replaceState(history.state, '', url);
    setTheme(next);
  };
  return (
    <button
      id="theme-toggle"
      type="button"
      onClick={toggle}
      aria-pressed={theme === 'smalltalk'}
      title="Visual homage to the Smalltalk-80 environment; changes only colors, borders and type"
      className="ci-button rounded-md border border-line-strong bg-raised px-2 py-1 font-mono text-xs text-label hover:bg-raised-strong"
    >
      {theme === 'smalltalk' ? 'Theme: Smalltalk-80' : 'Theme: modern'}
    </button>
  );
}
