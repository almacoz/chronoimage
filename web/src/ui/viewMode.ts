/**
 * The page has two views (spec 3, U4). The simple view shows the header, how it works, the demo, the narrator and the panel of the
 * current demo step; the full view shows every panel. A first visit gets the simple view.
 *
 * Which one is used: `?view=simple|full` in the address (an explicit override, also what the browser checks use), else the last choice
 * kept in localStorage, else simple.
 */
export type ViewMode = 'simple' | 'full';
export const VIEW_STORAGE_KEY = 'chronoimage-view';
const isView = (value: string | null): value is ViewMode => value === 'simple' || value === 'full';

/** The view to start in, from the address parameter and the stored choice (either may be missing or not a view). */
export function chooseView(param: string | null, stored: string | null): ViewMode {
  if (isView(param)) return param;
  if (isView(stored)) return stored;
  return 'simple';
}

export function initialView(): ViewMode {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(VIEW_STORAGE_KEY);
  } catch {
    /* storage unavailable (private mode): the default applies */
  }
  return chooseView(new URLSearchParams(location.search).get('view'), stored);
}

/**
 * Keep the stored choice and the address in step with the view the user picked. The `view` parameter is an override for the first
 * load, so it is removed from the address when the user chooses: a reload then follows the choice, not the old parameter.
 */
export function applyView(view: ViewMode): void {
  const url = new URL(location.href);
  if (url.searchParams.has('view')) {
    url.searchParams.delete('view');
    history.replaceState(history.state, '', url);
  }
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    /* storage unavailable: the choice lasts until the page is reloaded */
  }
}
