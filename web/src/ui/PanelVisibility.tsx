import { useContext, useEffect, type ReactNode } from 'react';
import { ShownPanels } from './panelShown.js';
import { currentStepIndex, STEP_PANELS, visiblePanels, type PanelId } from './simpleView.js';

/**
 * Which panels are shown (spec 3, U4). In the full view every panel is; in the simple view only those of the demo's current step and
 * the one the user was last taken to. A `Panel` with one of the ids in `ALL_PANELS` asks this context, so the page does not repeat the
 * rule at every panel. The steps arrive as a prop and the current one is found here.
 */
export function PanelVisibility({ simple, steps, looked, children }: {
  simple: boolean;
  steps: ReadonlyArray<{ id: string; done: boolean }>;
  looked: PanelId | null;
  children: ReactNode;
}) {
  const stepId = steps[currentStepIndex(steps)]?.id ?? null;
  // Arriving at a step (or at the simple view) opens the collapsible panels that step uses, so what it is about is not behind a click.
  useEffect(() => {
    if (!simple || stepId === null || !Object.hasOwn(STEP_PANELS, stepId)) return;
    for (const id of STEP_PANELS[stepId]) {
      const own = document.getElementById(id)?.querySelector(':scope > details');
      if (own instanceof HTMLDetailsElement) own.open = true;
    }
  }, [simple, stepId]);
  return <ShownPanels.Provider value={simple ? visiblePanels(stepId, looked) : null}>{children}</ShownPanels.Provider>;
}

/** A row of panels. With one panel left it takes the whole width instead of half of it. */
export function PanelGrid({ ids, className, children }: { ids: PanelId[]; className: string; children: ReactNode }) {
  const shown = useContext(ShownPanels);
  const visible = ids.filter(id => shown === null || shown.has(id)).length;
  return <div className={`grid gap-6 ${className} ${visible > 1 ? 'xl:grid-cols-2' : ''}`}>{children}</div>;
}
