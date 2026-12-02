/**
 * Default work factor (propagation rounds per step). Chosen in Gate 2
 * (design.md, Gate 2 decision, Dec 2, 2026) and frozen with the guest:
 * recorded fixtures are only valid for this value. Changing it makes every
 * recorded request hash miss, so Recorded mode then needs Live.
 * web/smoke-guest.mjs repeats the value; defaults.test.ts keeps them equal.
 */
export const DEFAULT_WORK_FACTOR = 500;

/**
 * SHA-256 of the frozen guest (web/public/agent.wasm, tag guest-frozen).
 * Recorded fixtures are valid only for this module; defaults.test.ts fails
 * if the committed module changes.
 */
export const FROZEN_MODULE_SHA256 = '8bc4dab7ee6c4eff183ad987e426d4f0e24a8c6b8689dcf27a5714d35e4e7be7';

/** Default strategy of the base run. */
export const DEFAULT_STRATEGY = 0;

/** Default fork point of the demo path (snapshot after this many steps). */
export const DEFAULT_FORK_STEP = 6;
/**
 * Work factors offered for branch B's config edit in the Fork panel. Which
 * of them run offline is found by actually running them (forkCoverage).
 */
export const FORK_WORK_FACTOR_CHOICES = [100, 250, 500, 1000];
