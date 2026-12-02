/**
 * Default work factor (propagation rounds per step). Chosen in Gate 2
 * (design.md, Gate 2 decision, Dec 2, 2026) and frozen with the guest:
 * recorded fixtures are only valid for this value. Changing it makes every
 * recorded request hash miss, so Recorded mode then needs Live.
 * web/smoke-guest.mjs repeats the value; defaults.test.ts keeps them equal.
 */
export const DEFAULT_WORK_FACTOR = 500;

/** Default strategy of the base run. */
export const DEFAULT_STRATEGY = 0;

/** Default fork point of the demo path (snapshot after this many steps). */
export const DEFAULT_FORK_STEP = 6;
