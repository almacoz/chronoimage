# How ChronoImage was built with Kiro (living log)

Add dated notes while building. This becomes the write-up. Be specific and honest, including what did not work.

## IDE / CLI / Web / Crew
- Which surfaces were used and how they differed:
  - **Dec 1, 2026:** Using Kiro IDE for the entire build. Starting with Task 1 (scaffold).

## Specs
- How the spec was structured, what changed between the first draft and the final, spec-driven versus vibe coding:
  - **Dec 1, 2026:** Specs are in `.kiro/specs/chronoimage/` (requirements.md, design.md, tasks.md). Product brief and steering guides in `.kiro/steering/`. Working strictly spec-driven per the hard rules: no hardcoded metrics, no scope creep, stop at decision points.

## Steering
- Which steering files made the biggest difference (product, tech, determinism-and-honesty) and an example of Kiro obeying them:
  - **Dec 1, 2026:** Read determinism-and-honesty.md and tech.md. These define the integer-only arithmetic rule, the "no fake numbers" principle, and the stack (Rust no_std, Vite + React + TS, Comlink, Vitest + fast-check).

## Hooks
- Hook A / Hook B: what they automated and what they caught:
  - (To be added in Task 23)

## Property-based testing
- Properties written, bugs found that unit tests would likely have missed:
  - **Dec 1, 2026, Task 3:** Set up Engine core with chunking (4 KiB, SHA-256), ChunkStore (content-addressed, dedup, zero chunks implicit), capture (telemetry: time, dirty chunks, payload bytes, manifest bytes), restore (live diff-write and fresh-instance full write), fork (shallow copy of chunk hashes). Wrote 14 unit tests covering safepoint checks, capture/restore round-trip, diff-write optimization, zero-chunk handling, fork isolation. All tests green.
  - **Dec 1, 2026, Task 4:** Added fast-check properties against real `web/public/agent.wasm`. Property 1 varies the checkpoint, captures a live guest, restores into a fresh guest, continues with the same responses, and compares final SHA-256 memory hashes. Property 2 varies the fork point, restores two real guests from one snapshot, writes separate strategies, and checks prompt divergence plus parent and sibling isolation. Both properties pass.

## MCP / powers / custom agents
- What was enabled, what it made possible:
  - (To be added if used in Task 24)

## Surprises
- Moments where Kiro surprised us (good or bad):
  - **Dec 1, 2026, Task 1:** Kiro created the Vite project structure seamlessly. The npm install hung briefly but completed. Tailwind 4.3.5 was installed (newer than expected), which required @tailwindcss/postcss instead of the old postcss plugin. Adjusted and build succeeded on second attempt. Fast-check integration worked immediately.
  - **Dec 1, 2026, Task 2 - The Null Pointer Write Bug:** Spent ~90 minutes debugging why the guest's prompt writes never appeared in the runtime's view of memory. Guest code looked correct, but writes were silently disappearing. The root cause: `io_ptr()` returned 0 (hardcoded offset), and writing to address 0 is undefined behavior in Rust/LLVM. In release builds with optimizations, the compiler can delete the store or turn the path into unreachable. This matched all symptoms: writes never appeared, and adding debug loops caused hangs (optimizer turned invalid paths into infinite loops). **Fix:** Used `#[repr(C)] static mut` allocations and `core::ptr::addr_of_mut!` to get real non-zero addresses. Moved overlap checks to the host (linker decides layout order). Changed all `loop {}` panics to `core::arch::wasm32::unreachable()` so failures trap instead of hang. **Lesson:** The spec's focus on determinism and the protocol being the foundation for effect logs and snapshots meant this HAD to be caught and fixed properly - no workarounds. The systematic debugging (checking pointer values, verifying memory layout, testing protocol with explicit lengths) isolated it cleanly.
  - **Dec 1, 2026, Task 2 - Timing Investigation:** Steps 5-11 run 10-30x faster (0.6-3ms) than steps 0-4 (10-116ms). Root cause: hash table dynamics. Steps 0-4 are insert-heavy with many collisions as the open-addressed table fills to 50-60% capacity (1708→4486 terms). Steps 5-11 are lookup-heavy with fewer new insertions (4486→6924, ~350 new terms per step vs ~800 early). This is expected and correct behavior for open addressing with linear probing.
  - **Dec 1, 2026, Task 2 - The Edge-Drops Bug:** After explaining the timing behavior, realized there was a second anomaly: edges dropped to 0 at step 7. This was a true bug. The fixed-capacity edge table (MAX_EDGES=16384 initially) filled at step 6 (~12K new edges). Steps 7+ called `add_edge()` but it returned false, so no edges were added. Without edges, the graph was empty, so score propagation and prompt generation ran 10-100x faster. **Fix:** Measured actual peak edge count (~27K across 12 steps), set MAX_EDGES=65536 (2× rounded to power of 2). Added `edge_table_full_drops` counter and regression assertions in the smoke test. **Lesson:** Work counters (terms_found, edges_added, propagation_ops) are essential for detecting silent capacity bugs. The spec's requirement to "measure everything" and "never invent numbers" meant we had the data to diagnose this immediately. Without counters, the edge-drops bug would have looked like a performance win, not a correctness failure.
