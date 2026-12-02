import { CHUNK_SIZE } from '../engine/chunk.js';
import { DEFAULT_WORK_FACTOR } from '../runtime/defaults.js';

const KIB = `${CHUNK_SIZE / 1024} KiB`;

/**
 * Tooltip texts, at most 140 characters each (helpText.test.ts). Each one states
 * only what the code does or what was measured; no numbers beyond fixed
 * constants of the module.
 */
export const HELP = {
  text: 'Frankenstein by Mary Shelley (1831 edition, public domain), split into 12 segments and compiled into the agent. One segment per step.',
  snapshot: `The agent's whole memory after a step, kept as one SHA-256 per ${KIB} chunk. Only chunks not already stored add bytes.`,
  chunk: `A ${KIB} slice of the agent's memory, named by its SHA-256. Identical chunks are stored once and shared by snapshots and branches.`,
  heatmap: `One cell per ${KIB} chunk, read from snapshot manifests. The legend says which cells changed in the step or differ between branches.`,
  cold: 'Redo steps 1..N on a fresh instance. The race serves the answers this run already got; a real restart would ask the LLM again.',
  replay: 'Redo steps 1..N on a fresh instance, feeding back each logged LLM answer after checking its request hash. No LLM call.',
  restore: 'Write every chunk of snapshot N into a fresh instance and continue from there. No step is re-run and no LLM call is made.',
  fork: 'Two new instances restored from one snapshot. They share chunks until they write different bytes; B can get an edited config.',
  config: "Two numbers in the agent's memory: strategy and work_factor. The agent reads them at every step, so an edit changes what follows.",
  workFactor: `Propagation rounds per step: more rounds, more compute. Answers were recorded at ${DEFAULT_WORK_FACTOR}; other values may ask unrecorded questions.`,
  mode: 'Recorded serves real LLM answers captured once from the provider, with no network. Live asks the provider via /api/llm and spends credit.',
  image: 'One gzip file with a snapshot, its chunks, the effect log and the module hash, sealed by a SHA-256. A changed byte is rejected.',
  module: 'SHA-256 of agent.wasm. A snapshot or a .chrono image restores only into a module with exactly this hash.',
  liveEdit: "As in Smalltalk-80's Inspector: write a new value into the running agent's memory between steps. It continues from there, no restart.",
  derived: 'Computed from values stored with each recorded answer (latency, tokens, cost), not measured in this browser now.',
} as const;

export type HelpTerm = keyof typeof HELP;
