#!/usr/bin/env node
import { readFile } from 'fs/promises';
import { performance } from 'perf_hooks';

const wasmPath = new URL('./public/agent.wasm', import.meta.url);
const wasmBytes = await readFile(wasmPath);

// Instantiate with no imports
const module = await WebAssembly.compile(wasmBytes);
const instance = await WebAssembly.instantiate(module, {});

const { memory, init, step, io_ptr, io_cap, config_ptr, config_cap, state_ptr, state_cap,
        state_entry_size, state_entry_count } = instance.exports;

// Verify no imports
const moduleImports = WebAssembly.Module.imports(module);
if (moduleImports.length > 0) {
  console.error('❌ FAIL: Module has imports:', moduleImports);
  process.exit(1);
}
console.log('✓ Module has no imports');

// Verify memory is 8 MiB fixed
const memPages = memory.buffer.byteLength / 65536;
if (memPages !== 128) {
  console.error(`❌ FAIL: Memory is ${memPages} pages, expected 128 (8 MiB)`);
  process.exit(1);
}
console.log(`✓ Memory is 8 MiB (${memPages} pages, fixed)`);

// Initialize config: strategy 0, work_factor 10
const ioAddr = io_ptr();
const ioCap = io_cap();
const cfgAddr = config_ptr();
const cfgCap = config_cap();
const stateAddr = state_ptr();
const stateCap = state_cap();
const memSize = memory.buffer.byteLength;

console.log('\nMemory layout:');
console.log(`  Total memory: ${memSize} bytes (${memSize / (1024*1024)} MiB)`);
console.log(`  IO:     0x${ioAddr.toString(16).padStart(8, '0')} - 0x${(ioAddr + ioCap).toString(16).padStart(8, '0')} (${ioCap} bytes)`);
console.log(`  Config: 0x${cfgAddr.toString(16).padStart(8, '0')} - 0x${(cfgAddr + cfgCap).toString(16).padStart(8, '0')} (${cfgCap} bytes)`);
console.log(`  State:  0x${stateAddr.toString(16).padStart(8, '0')} - 0x${(stateAddr + stateCap).toString(16).padStart(8, '0')} (${stateCap} bytes)`);

// Check all pointers are non-zero
if (ioAddr === 0 || cfgAddr === 0 || stateAddr === 0) {
  console.error('❌ FAIL: Zero address detected');
  process.exit(1);
}
console.log('✓ All pointers non-zero');

// Check all regions inside memory
if (ioAddr + ioCap > memSize || cfgAddr + cfgCap > memSize || stateAddr + stateCap > memSize) {
  console.error('❌ FAIL: Region outside memory bounds');
  process.exit(1);
}
console.log('✓ All regions within 8 MiB memory');

// Check pairwise non-overlapping (any order)
const overlaps = (a_start, a_size, b_start, b_size) => {
  const a_end = a_start + a_size;
  const b_end = b_start + b_size;
  return !(a_end <= b_start || b_end <= a_start);
};

if (overlaps(ioAddr, ioCap, cfgAddr, cfgCap) ||
    overlaps(ioAddr, ioCap, stateAddr, stateCap) ||
    overlaps(cfgAddr, cfgCap, stateAddr, stateCap)) {
  console.error('❌ FAIL: Regions overlap');
  process.exit(1);
}
console.log('✓ Regions do not overlap');

const configView = new DataView(memory.buffer, cfgAddr, cfgCap);
configView.setUint32(0, 0, true); // strategy
configView.setUint32(4, 10, true); // work_factor

// Initialize agent
init();
console.log('✓ Agent initialized');

// Print static memory sizes
const termTableSize = 16384 * 48; // entries (Option<Term> ~48 bytes each)
const edgeTableSize = 65536 * 8;  // (u32, u32) pairs
const stateSize = 1056;
const ioSize = 65536;
const totalStatic = termTableSize + edgeTableSize + stateSize + ioSize + 100000; // ~100KB other
const memTotal = 8 * 1024 * 1024;
console.log(`\nStatic memory usage:`);
console.log(`  TermTable: ${(termTableSize / 1024).toFixed(0)} KB (16384 slots)`);
console.log(`  EdgeTable: ${(edgeTableSize / 1024).toFixed(0)} KB (65536 slots)`);
console.log(`  Total static: ~${(totalStatic / 1024 / 1024).toFixed(2)} MiB`);
console.log(`  Headroom: ${((memTotal - totalStatic) / 1024 / 1024).toFixed(2)} MiB\n`);

const timings = [];
const testResponses = [
  "An explorer embarks on a perilous Arctic voyage driven by ambition and curiosity.",
  "The narrator recounts his obsessive pursuit of knowledge and the fateful consequences.",
  "Victor Frankenstein creates a living being from assembled corpses, driven by scientific ambition.",
  "The creator is horrified by his creation and abandons it in terror and disgust.",
  "Isolation transforms both creator and creature, breeding despair and resentment.",
  "The creature demands a companion, pleading for relief from its unbearable loneliness.",
  "Victor faces a terrible choice between compassion and fear of further consequences.",
  "The creature vows revenge after Victor destroys the unfinished companion.",
  "Tragedy strikes as the creature murders those Victor loves, one by one.",
  "Victor loses everything dear to him as the price of his unholy creation.",
  "Victor pursues the creature across the ice in a final, desperate confrontation.",
  "Both creator and creature meet their ends in the frozen Arctic waste.",
];

// Run 12 steps
for (let i = 0; i < 12; i++) {
  const startTime = performance.now();
  
  // Write test response if not first step
  if (i > 0) {
    const encoder = new TextEncoder();
    const responseBytes = encoder.encode(testResponses[i - 1]);
    const ioRegion = new Uint8Array(memory.buffer, io_ptr(), io_cap());
    ioRegion.set(responseBytes);
  }
  
  const inputLen = i === 0 ? 0 : testResponses[i - 1].length;
  const result = step(inputLen);
  const stepTime = performance.now() - startTime;
  timings.push(stepTime);
  
  // Extract status and length
  const status = (result >> 24) & 0xFF;
  const promptLen = result & 0xFFFFFF;
  
  if (status !== 0) { // STATUS_EFFECT
    console.error(`❌ FAIL: Step ${i} returned status ${status}, expected 0`);
    process.exit(1);
  }
  
  // Read prompt (exact length, no NUL scanning)
  const ioRegion = new Uint8Array(memory.buffer, io_ptr(), io_cap());
  const decoder = new TextDecoder();
  const prompt = decoder.decode(ioRegion.slice(0, promptLen));
  
  // Read state block including counters
  const stateView = new DataView(memory.buffer, stateAddr, stateCap);
  const vocabSize = stateView.getUint32(4, true);
  const tokensProcessed = stateView.getUint32(412, true);
  const newTerms = stateView.getUint32(416, true);
  const tableProbes = stateView.getUint32(420, true);
  const edgesUpdated = stateView.getUint32(424, true);
  const propagationRounds = stateView.getUint32(428, true);
  const stopwordDrops = stateView.getUint32(432, true);
  const tableFullDrops = stateView.getUint32(436, true);
  const edgeTableFullDrops = stateView.getUint32(440, true);
  
  // Read top 10 terms from state block using exported layout
  const entrySize = state_entry_size();
  const entryCount = state_entry_count();
  const topTerms = [];
  for (let j = 0; j < entryCount; j++) {
    const offset = 8 + j * entrySize; // top_terms starts at offset 8
    const termBytes = new Uint8Array(memory.buffer, stateAddr + offset, 32);
    let termLen = 0;
    while (termLen < 32 && termBytes[termLen] !== 0) termLen++;
    if (termLen > 0) {
      const term = decoder.decode(termBytes.slice(0, termLen));
      const score = stateView.getUint32(offset + 32, true);
      topTerms.push({ term, score });
    }
  }
  
  // Assertions
  if (promptLen === 0) {
    console.error(`❌ FAIL: Step ${i} returned empty prompt`);
    process.exit(1);
  }
  
  if (testResponses.includes(prompt)) {
    console.error(`❌ FAIL: Step ${i} prompt matches a test response: "${prompt}"`);
    process.exit(1);
  }
  
  // Check that prompt contains at least 5 of the top terms
  let termsFound = 0;
  const promptLower = prompt.toLowerCase();
  for (const { term } of topTerms.slice(0, 10)) {
    if (promptLower.includes(term.toLowerCase())) {
      termsFound++;
    }
  }
  
  if (termsFound < 5) {
    console.error(`❌ FAIL: Step ${i} prompt contains only ${termsFound}/10 top terms (need >= 5)`);
    console.error(`  Prompt: "${prompt}"`);
    console.error(`  Top terms: ${topTerms.map(t => t.term).join(', ')}`);
    process.exit(1);
  }
  
  // Regression assertions (non-timing)
  if (edgeTableFullDrops > 0) {
    console.error(`❌ FAIL: Step ${i} edge_table_full_drops=${edgeTableFullDrops}, expected 0`);
    process.exit(1);
  }
  if (tableFullDrops > 0) {
    console.error(`❌ FAIL: Step ${i} table_full_drops=${tableFullDrops}, expected 0`);
    process.exit(1);
  }
  if (edgesUpdated === 0) {
    console.error(`❌ FAIL: Step ${i} edges_updated=0, expected > 0`);
    process.exit(1);
  }
  if (propagationRounds === 0) {
    console.error(`❌ FAIL: Step ${i} propagation_rounds=0, expected > 0`);
    process.exit(1);
  }
  
  console.log(`Step ${i}: ${stepTime.toFixed(2)}ms, vocab=${vocabSize}`);
  console.log(`  Prompt: "${prompt}"`);
  console.log(`  Work: tok=${tokensProcessed}, new=${newTerms}, probes=${tableProbes}, edges=${edgesUpdated}, prop=${propagationRounds}`);
}

// Final step should return STATUS_DONE
const finalResult = step(testResponses[11].length);
const finalStatus = (finalResult >> 24) & 0xFF;
if (finalStatus !== 1) { // STATUS_DONE
  console.error(`❌ FAIL: Final step returned status ${finalStatus}, expected 1 (DONE)`);
  process.exit(1);
}

// Read state block
const stateView = new DataView(memory.buffer, state_ptr(), 1024);
const finalStep = stateView.getUint32(0, true);
const vocabSize = stateView.getUint32(4, true);

console.log(`\n✓ Agent completed 12 steps`);
console.log(`\nFinal state block:`);
console.log(`  Step: ${finalStep}`);
console.log(`  Vocab size: ${vocabSize}`);
console.log(`\nTop 10 terms:`);
for (let i = 0; i < 10; i++) {
  const offset = 8 + i * 37;
  const termBytes = new Uint8Array(memory.buffer, state_ptr() + offset, 32);
  let termLen = 0;
  while (termLen < 32 && termBytes[termLen] !== 0) termLen++;
  const term = new TextDecoder().decode(termBytes.slice(0, termLen));
  const score = stateView.getUint32(offset + 32, true);
  if (term) {
    console.log(`  ${i + 1}. "${term}" (score: ${score})`);
  }
}

const avgTime = timings.reduce((a, b) => a + b, 0) / timings.length;
const minTime = Math.min(...timings);
const maxTime = Math.max(...timings);

console.log(`\nTiming (work_factor=10, test mode):`);
console.log(`  Average: ${avgTime.toFixed(2)}ms per step`);
console.log(`  Min: ${minTime.toFixed(2)}ms`);
console.log(`  Max: ${maxTime.toFixed(2)}ms`);

console.log(`\nModule size: ${(wasmBytes.length / 1024).toFixed(1)} KB`);
console.log(`\n✓ All checks passed`);

console.log('\n=== Run 2 (JIT warmup test) ===\n');
init();
const timings2 = [];

for (let i = 0; i < 12; i++) {
  if (i > 0) {
    const encoder = new TextEncoder();
    const responseBytes = encoder.encode(testResponses[i - 1]);
    const ioRegion = new Uint8Array(memory.buffer, io_ptr(), io_cap());
    ioRegion.set(responseBytes);
  }
  
  const startTime = performance.now();
  const result = step(i === 0 ? 0 : testResponses[i - 1].length);
  const stepTime = performance.now() - startTime;
  timings2.push(stepTime);
  
  const status = (result >> 24) & 0xFF;
  if (status !== 0) {
    console.error(`❌ FAIL: Run 2 step ${i} status ${status}`);
    process.exit(1);
  }
  
  // Read counters
  const stateView2 = new DataView(memory.buffer, stateAddr, stateCap);
  const tokens = stateView2.getUint32(412, true);
  const newTerms = stateView2.getUint32(416, true);
  const probes = stateView2.getUint32(420, true);
  const edges = stateView2.getUint32(424, true);
  
  console.log(`Step ${i}: ${stepTime.toFixed(2)}ms, tokens=${tokens}, new=${newTerms}, probes=${probes}, edges=${edges}`);
}

const finalResult2 = step(testResponses[11].length);
if (((finalResult2 >> 24) & 0xFF) !== 1) {
  console.error(`❌ FAIL: Run 2 final status`);
  process.exit(1);
}

const avgTime2 = timings2.reduce((a, b) => a + b) / timings2.length;
console.log(`\nRun 2 avg: ${avgTime2.toFixed(2)}ms`);

console.log('\n=== Timing comparison ===');
console.log('Run 1:', timings.map(t => t.toFixed(1)).join(', '));
console.log('Run 2:', timings2.map(t => t.toFixed(1)).join(', '));
