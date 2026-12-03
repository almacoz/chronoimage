/**
 * Which panels the simple view shows (spec 3, U4). The panels stay in the page, hidden, so their ids and contents are kept; this decides
 * only which are visible. The mapping is by the demo's step id, for the seven-step demo and the four-step demo of an opened image.
 */
export const ALL_PANELS = ['run-panel', 'recover-panel', 'fork-panel', 'inspector-panel', 'memory-panel', 'image-section', 'transcript-panel'] as const;
export type PanelId = (typeof ALL_PANELS)[number];

export const STEP_PANELS: Readonly<Record<string, readonly PanelId[]>> = {
  run: ['run-panel'],
  crash: ['recover-panel'],
  race: ['recover-panel'],
  proceed: ['run-panel'],
  // The red cells of an edit live in Memory, so the review step shows it next to the Inspector.
  review: ['inspector-panel', 'memory-panel'],
  // Branch B is corrected in the Inspector before both branches run, so the fork step shows it next to the Fork panel.
  fork: ['fork-panel', 'inspector-panel'],
  save: ['image-section'],
  // The short demo of an opened image.
  continue: ['run-panel'],
};

/** Places the page can scroll to that are inside a panel (or not a panel at all: the module consent is always shown). */
const INSIDE: Readonly<Record<string, PanelId | null>> = {
  'race-results': 'recover-panel',
  'fork-effect': 'fork-panel',
  'module-consent': null,
};

/** The panel that holds a place the page can reveal, or null when it is not in a panel. */
export function panelOf(target: string): PanelId | null {
  if (Object.hasOwn(INSIDE, target)) return INSIDE[target];
  return (ALL_PANELS as readonly string[]).includes(target) ? (target as PanelId) : null;
}

/** The step the demo is at: the first that is not done, or the last when all are done (-1 when there are no steps). */
export function currentStepIndex(steps: ReadonlyArray<{ done: boolean }>): number {
  const index = steps.findIndex(step => !step.done);
  return index >= 0 ? index : steps.length - 1;
}

/**
 * The panels to show in the simple view: those of the current step, plus the one the user was last taken to ("Look at it here",
 * or what a demo button revealed). A step this module does not know shows every panel, so a new step is never left without one.
 */
export function visiblePanels(stepId: string | null, looked: PanelId | null): Set<PanelId> {
  const own = stepId !== null && Object.hasOwn(STEP_PANELS, stepId) ? STEP_PANELS[stepId] : undefined;
  const shown = new Set<PanelId>(own ?? ALL_PANELS);
  if (looked) shown.add(looked);
  return shown;
}
