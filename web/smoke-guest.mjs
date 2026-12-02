// Smoke test for the guest ABI and behaviour (npm run smoke:guest).
// Responses below are TEST DATA, not real LLM output.
import { readFile } from 'fs/promises';
import { performance } from 'perf_hooks';

const EXPECTED_LAYOUT_VERSION = 2;
const STEPS = 12;
// Must equal DEFAULT_WORK_FACTOR in src/runtime/defaults.ts (checked by defaults.test.ts).
const WORK_FACTOR = 500;
const OFF = {
  step: 0, vocab: 4, topTerms: 8, summaryCount: 408, tokens: 412, newTerms: 416, probes: 420,
  edgesAdded: 424, rounds: 428, stopwordDrops: 432, tableFullDrops: 436, edgeListFullDrops: 440,
  edgeDedupFullDrops: 444,
};

const testResponses = [
  'An explorer embarks on a perilous Arctic voyage driven by ambition and curiosity.',
  'The narrator recounts his obsessive pursuit of knowledge and the fateful consequences.',
  'Victor Frankenstein creates a living being from assembled corpses, driven by scientific ambition.',
  'The creator is horrified by his creation and abandons it in terror and disgust.',
  'Isolation transforms both creator and creature, breeding despair and resentment.',
  'The creature demands a companion, pleading for relief from its unbearable loneliness.',
  'Victor faces a terrible choice between compassion and fear of further consequences.',
  'The creature vows revenge after Victor destroys the unfinished companion.',
  'Tragedy strikes as the creature murders those Victor loves, one by one.',
  'Victor loses everything dear to him as the price of his unholy creation.',
  'Victor pursues the creature across the ice in a final, desperate confrontation.',
  'Both creator and creature meet their ends in the frozen Arctic waste.',
];

const fail = message => {
  console.error(`❌ FAIL: ${message}`);
  process.exit(1);
};
const ok = message => console.log(`✓ ${message}`);

const wasmBytes = await readFile(new URL('./public/agent.wasm', import.meta.url));
const module = await WebAssembly.compile(wasmBytes);

// --- Module and memory checks -------------------------------------------
if (WebAssembly.Module.imports(module).length > 0) fail(`module has imports: ${JSON.stringify(WebAssembly.Module.imports(module))}`);
ok('Module has no imports');

function instantiate() {
  return new WebAssembly.Instance(module, {}).exports;
}

const probe = instantiate();
const memSize = probe.memory.buffer.byteLength;
if (memSize !== 8 * 1024 * 1024) fail(`memory is ${memSize} bytes, expected 8 MiB`);
ok('Memory is 8 MiB (128 pages, fixed)');

if (probe.state_layout_version() !== EXPECTED_LAYOUT_VERSION) {
  fail(`state layout version ${probe.state_layout_version()}, expected ${EXPECTED_LAYOUT_VERSION}`);
}
ok(`State layout version ${EXPECTED_LAYOUT_VERSION}`);

const regions = {
  IO: [probe.io_ptr(), probe.io_cap()],
  Config: [probe.config_ptr(), probe.config_cap()],
  State: [probe.state_ptr(), probe.state_cap()],
};
for (const [name, [addr, size]] of Object.entries(regions)) {
  if (addr === 0) fail(`${name} pointer is 0`);
  if (addr + size > memSize) fail(`${name} region outside memory`);
}
const list = Object.values(regions);
for (let i = 0; i < list.length; i++) {
  for (let j = i + 1; j < list.length; j++) {
    const [a, as] = list[i];
    const [b, bs] = list[j];
    if (!(a + as <= b || b + bs <= a)) fail('regions overlap');
  }
}
ok('Regions non-zero, inside memory, non-overlapping');
if (probe.state_entry_size() !== 40 || probe.state_entry_count() !== 10) fail('TermEntry layout changed');

// Static footprint, measured by the linker (__heap_base = end of stack + data).
const heapBase = probe.heap_base();
console.log('\nStatic memory (linker-measured):');
console.log(`  stack + static data: ${heapBase} bytes (${(heapBase / 1048576).toFixed(2)} MiB)`);
console.log(`  headroom:            ${memSize - heapBase} bytes (${((memSize - heapBase) / 1048576).toFixed(2)} MiB)`);
if (heapBase >= memSize) fail('static data does not fit in 8 MiB');

// --- Run helpers -----------------------------------------------------------
function readTop(e) {
  const view = new DataView(e.memory.buffer, e.state_ptr(), e.state_cap());
  const out = [];
  for (let j = 0; j < 10; j++) {
    const offset = OFF.topTerms + j * 40;
    const bytes = new Uint8Array(e.memory.buffer, e.state_ptr() + offset, 32);
    let len = 0;
    while (len < 32 && bytes[len] !== 0) len++;
    if (len === 0) continue;
    out.push({
      term: new TextDecoder().decode(bytes.slice(0, len)),
      score: view.getUint32(offset + 32, true),
      degree: view.getUint32(offset + 36, true),
    });
  }
  return out;
}

function run(strategy, workFactor) {
  const e = instantiate();
  const cfg = new DataView(e.memory.buffer, e.config_ptr(), e.config_cap());
  cfg.setUint32(0, strategy, true);
  cfg.setUint32(4, workFactor, true);
  e.init();
  const steps = [];
  for (let i = 0; i < STEPS; i++) {
    let inputLen = 0;
    if (i > 0) {
      const bytes = new TextEncoder().encode(testResponses[i - 1]);
      new Uint8Array(e.memory.buffer, e.io_ptr(), e.io_cap()).set(bytes);
      inputLen = bytes.byteLength;
    }
    const start = performance.now();
    const result = e.step(inputLen) >>> 0;
    const ms = performance.now() - start;
    const status = result >>> 24;
    const promptLen = result & 0xffffff;
    if (status !== 0) fail(`strategy ${strategy} step ${i + 1} returned status ${status}, expected 0 (effect)`);
    if ((e.last_result() >>> 0) !== result) fail(`last_result() does not match step() at step ${i + 1}`);
    const prompt = new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.io_ptr(), promptLen));
    const view = new DataView(e.memory.buffer, e.state_ptr(), e.state_cap());
    const counter = key => view.getUint32(OFF[key], true);
    steps.push({
      step: i + 1, ms, prompt, top: readTop(e),
      vocab: counter('vocab'), tokens: counter('tokens'), newTerms: counter('newTerms'), probes: counter('probes'),
      edgesAdded: counter('edgesAdded'), rounds: counter('rounds'), stopwordDrops: counter('stopwordDrops'),
      tableFullDrops: counter('tableFullDrops'), edgeListFullDrops: counter('edgeListFullDrops'),
      edgeDedupFullDrops: counter('edgeDedupFullDrops'),
    });
  }
  const finalBytes = new TextEncoder().encode(testResponses[STEPS - 1]);
  new Uint8Array(e.memory.buffer, e.io_ptr(), e.io_cap()).set(finalBytes);
  if ((e.step(finalBytes.byteLength) >>> 24) !== 1) fail(`strategy ${strategy}: final step did not return DONE`);
  return steps;
}

function checkRun(strategy, steps) {
  const key = strategy === 0 ? 'degree' : 'score';
  for (const s of steps) {
    const where = `strategy ${strategy} step ${s.step}`;
    if (s.prompt.length === 0) fail(`${where}: empty prompt`);
    if (testResponses.includes(s.prompt)) fail(`${where}: prompt equals a test response`);
    if (s.top.length !== 10) fail(`${where}: ${s.top.length} top terms, expected 10`);
    const termsInPrompt = s.top.filter(t => s.prompt.toLowerCase().includes(t.term)).length;
    if (termsInPrompt !== 10) fail(`${where}: prompt contains ${termsInPrompt}/10 top terms`);
    for (let j = 1; j < s.top.length; j++) {
      if (s.top[j][key] > s.top[j - 1][key]) fail(`${where}: top terms not sorted by ${key}`);
    }
    if (s.tableFullDrops) fail(`${where}: table_full_drops=${s.tableFullDrops}`);
    if (s.edgeListFullDrops) fail(`${where}: edge_table_full_drops=${s.edgeListFullDrops}`);
    if (s.edgeDedupFullDrops) fail(`${where}: edge_dedup_full_drops=${s.edgeDedupFullDrops}`);
    if (s.edgesAdded === 0) fail(`${where}: edges_updated=0`);
    if (s.rounds !== WORK_FACTOR) fail(`${where}: propagation_rounds=${s.rounds}, expected ${WORK_FACTOR}`);
  }
}

// --- Strategy 0 and 1 -------------------------------------------------------
const s0 = run(0, WORK_FACTOR);
const s1 = run(1, WORK_FACTOR);
checkRun(0, s0);
checkRun(1, s1);
ok(`Both strategies: 12 effect steps + DONE, 10 ranked terms in every prompt, no drops, ${WORK_FACTOR} rounds per step`);

console.log(`\nPer-step counters (strategy 0, work_factor=${WORK_FACTOR}):`);
console.log('step  vocab  tokens  new  probes  edges+  rounds  stopword  dropsT/L/D     ms');
for (const s of s0) {
  console.log(
    `${String(s.step).padStart(4)} ${String(s.vocab).padStart(6)} ${String(s.tokens).padStart(7)} ${String(s.newTerms).padStart(4)}` +
      ` ${String(s.probes).padStart(7)} ${String(s.edgesAdded).padStart(7)} ${String(s.rounds).padStart(7)} ${String(s.stopwordDrops).padStart(9)}` +
      `       ${s.tableFullDrops}/${s.edgeListFullDrops}/${s.edgeDedupFullDrops} ${s.ms.toFixed(2).padStart(6)}`,
  );
}
const totalEdges = s0.reduce((n, s) => n + s.edgesAdded, 0);
console.log(`unique directed edges after 12 steps: ${totalEdges}`);

const sameSteps = s0.filter((s, i) => s.top.map(t => t.term).join(',') === s1[i].top.map(t => t.term).join(',')).length;
const sameSets = s0.filter((s, i) => [...s.top.map(t => t.term)].sort().join(',') === [...s1[i].top.map(t => t.term)].sort().join(',')).length;
console.log(`\nStrategy comparison (work_factor=${WORK_FACTOR}):`);
console.log(`  steps whose top-10 lists differ (terms or order): ${STEPS - sameSteps} of ${STEPS}`);
console.log(`  steps whose top-10 term sets differ:             ${STEPS - sameSets} of ${STEPS}`);
for (const i of [0, 5, 11]) {
  console.log(`  step ${i + 1} s0 (degree): ${s0[i].top.map(t => `${t.term}:${t.degree}`).join(', ')}`);
  console.log(`  step ${i + 1} s1 (score):  ${s1[i].top.map(t => `${t.term}:${t.score}`).join(', ')}`);
}
if (sameSteps === STEPS) fail('strategy 0 and 1 produce identical top-10 lists on all 12 steps');
ok('Strategy 0 and 1 top-10 lists are not identical across all 12 steps');

// --- Determinism ------------------------------------------------------------
const again = run(0, WORK_FACTOR);
if (again.some((s, i) => s.prompt !== s0[i].prompt)) fail('two runs with the same config produced different prompts');
ok('Same config gives the same 12 prompts');

console.log(`\nModule size: ${(wasmBytes.length / 1024).toFixed(1)} KB`);
console.log('\n✓ All checks passed');
