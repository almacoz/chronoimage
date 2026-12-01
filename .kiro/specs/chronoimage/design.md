# Design Document: ChronoImage (web portal)

## Overview

A static React app plus one serverless function. A single Web Worker (the Runtime) owns everything stateful: the Rust/WASM Guest instances, the Engine, the chunk store and the effect log. The UI renders what the Runtime reports. The design favors few moving parts because the build window is days, not weeks.

## Architecture

```
Browser
├─ UI thread (React): timeline, controls, heatmap, panels, bench view
│        ▲ Comlink RPC + event stream
├─ Runtime Worker
│   ├─ Guest instances (agent.wasm, one per live branch)
│   ├─ Engine: chunker, SHA-256, ChunkStore, SnapshotGraph, Image (.chrono)
│   ├─ EffectLog + Executor (Live | Recorded)
│   └─ Telemetry (performance.now, counts, bytes)
│
Vercel
├─ static site
└─ api/llm.ts  (holds key, caps max_tokens, size limit, kill switch)
```

## Guest (Rust, no_std)

State machine: `step(input_len) -> status` with status `Effect | Done | Fail`.

Exports: `memory`, `io_ptr()`, `io_cap()`, `config_ptr()`, `state_ptr()`, `init()`, `step(input_len)`.

- **I/O region** (in linear memory): the Runtime writes the effect response, calls `step`, then reads the next effect request (UTF-8 prompt) from the same region.
- **Config block**: `strategy` (0 or 1), `work_factor`. Written by the Runtime before resuming a fork.
- **State block**: fixed layout (step, vocab size, top-10 terms with scores, summaries) documented in `guest/README.md`.
- **Corpus**: 12 public-domain text segments compiled in as static data (so the module hash covers it). Strip any distributor headers and trademarks; keep the attribution in the README.
- **Work per step**: tokenize a segment, update a fixed-capacity open-addressing term table and co-occurrence edges, then run `work_factor` rounds of integer score propagation. Strategy 0 ranks by degree, strategy 1 by propagated score, and the prompt style differs per strategy.
- **Build flags**: initial memory = max memory = 8 MiB, growth disabled; panic = abort; no imports.
- **Check**: at every safepoint the shadow stack pointer is identical (export `__stack_pointer` in tests and assert it).

## Engine

```ts
type ChunkId = number;                       // index into the store
interface Snapshot {
  id: number; parent: number | null;
  step: number; logCursor: number;
  chunks: Uint32Array;                       // 2048 ChunkIds at 8 MiB
  telemetry: CaptureTelemetry;
}
```

- **ChunkStore**: `put(bytes) -> {id, isNew}` dedups by SHA-256; `get(id)`; all-zero chunk is a distinguished id with no payload. In-memory (`Map`), explicitly labeled "surviving storage" in the crash demo.
- **capture(memory)**: for each 4 KiB chunk compute SHA-256, `put`, record id; dirty = id differs from the parent's id. Telemetry: time, dirty count, new payload bytes, manifest bytes (4 B per chunk).
- **restore(snapshot, target)**: if target is the live instance with a known current snapshot, write only chunks whose ids differ; otherwise instantiate a fresh module and write every chunk. Set step and cursor. Failure discards the instance.
- **fork(snapshot, n)**: n branches, each pointing at the same snapshot id; branches own their own instance, snapshots and log suffix. No chunk copying (the store is shared).
- **Image (.chrono)**: header JSON (version, module SHA-256, step, cursor, chunk table with hashes) + chunk payloads (non-zero only) + effect-log prefix, gzip-compressed with `CompressionStream`. Import recomputes every chunk hash and the module hash before touching any instance.
- **Capture cost gate**: hashing 8 MiB per step must stay small relative to step compute. If measured capture time is too high, switch to a retained previous-memory copy for dirty detection (compare words, hash only changed chunks) or reduce the heap to 4 MiB. Decide by measurement, record the decision here.

## Effects

```ts
interface LogEntry {
  seq: number; kind: 'llm';
  requestHash: string;                 // SHA-256 of the prompt bytes
  response: string;
  usage: { inputTokens: number; outputTokens: number };
  latencyMs: number;
  origin: 'live' | 'recorded';
  model: string; capturedAt?: string;
}
```

- **Replay**: entries with seq below the cursor are served from the log after verifying the request hash.
- **After the cursor**: Recorded fixtures keyed by request hash by default; the Live executor (POST `/api/llm`) only when the user toggles Live, with automatic fallback to Recorded. A miss with no live access raises `LiveRequired`.
- **Why Recorded is the default**: the Official Rules require the app to stay available free and unrestricted through January 29, 2027, so it must never depend on a paid key or a spend cap. Fixtures are real captured responses, labeled as such.
- **Fixtures**: produced once by the author through the Live path: base run (12 steps), plus the strategy-0 and strategy-1 suffixes from the default fork point. Stored in `fixtures/` with capture date and model id.
- **Proxy**: provider messages API, model from env (default a small, cheap model), fixed small `max_tokens`, request size cap, `LLM_DISABLED` kill switch. Set the provider-side monthly spend limit; that, not code, is the real cap.

## Recovery strategies (what the race measures)

| Strategy | What runs | Measured | Derived (labeled) |
|---|---|---|---|
| Cold restart | steps 0..N from scratch | compute time | tokens and LLM wait that would be re-spent, from recorded usage and latency |
| Journal replay | steps 0..N, effects served from the log | compute time | none |
| ChronoImage restore | instantiate + write chunks of snapshot N | restore time | none |

All three end with a state-hash comparison against the uninterrupted run.

## UI

```
┌ Header: ChronoImage     mode: LIVE | RECORDED     work factor ┐
├ Timeline: 1 2 3 … N      [Run][Pause][Crash at N][Fork][Download][Drop .chrono]
├ Branch A ───────────────────┬ Branch B ─────────────────────┤
│ heatmap (64×32)             │ heatmap (shared = grey)       │
│ state inspector + outputs   │ state inspector + outputs     │
├ Recovery race ─────────────────────────────────────────────┤
│ cold | journal replay | restore  (time, tokens, hash check) │
│ delta size | image size | capture overhead                  │
└─────────────────────────────────────────────────────────────┘
```

A second view, Benchmark, runs the sweep. A short guided path executes the real operations in sequence for the video.

## Benchmark protocol

Sweep over configurable N; per point: fresh instance, warm-up runs discarded, strategies interleaved, n repetitions (default 10). Sub-resolution operations are batched and divided; the observed timer resolution is reported. Output: raw samples, p50, p95, min, max, n, environment, hash-check results, JSON export. p95 flagged unreliable below n = 20.

## Error handling

| Error | Meaning |
|---|---|
| `NotAtSafepoint` | capture requested mid-step |
| `ModuleMismatch` / `VersionMismatch` | image does not match the running module or format |
| `IntegrityError` | chunk, table or module hash check failed |
| `NonDeterminismDetected` | replayed request hash differs from the log |
| `LiveRequired` | no live access and no matching fixture |

All typed, all surfaced in the UI, none leaves partial state.

## Correctness Properties

Property 1: Restore equivalence
*For any* sequence of effect responses, *any* strategy config and *any* cut step k, capturing at k, restoring into a fresh instance and continuing yields the same outputs and the same final memory hash as the uninterrupted run.
**Validates: Requirements 2.1, 3.1, 3.2**

Property 2: Fork isolation
*For any* snapshot S and *any* two continuations (distinct responses or configs), running one branch leaves S and the other branch's memory and log unchanged; forking S twice with identical continuations yields identical results.
**Validates: Requirements 5.1, 5.2**

Property 3: Image round trip and tamper detection
*For any* snapshot S, import(export(S)) into an empty runtime restores a state equal to S; *for any* single-byte corruption of the image, import fails with a typed error and changes no state.
**Validates: Requirements 7.1, 7.2, 7.3**

Property 4: Replay divergence is detected
*For any* log and *any* altered request during replay, the Runtime halts with `NonDeterminismDetected` and never serves the logged response.
**Validates: Requirements 8.5**

## Testing strategy

- Vitest + fast-check in Node against the real `agent.wasm`; generators produce effect responses, cut points and configs.
- Unit tests: chunker, dedup, manifest accounting, statistics (p50, p95, batching).
- Playwright smoke (if time): crash, recover, fork, drop image in a fresh context.
- Secret scan: grep build output, snapshots and images for the key pattern.

## Gates and cut order

- **Gate 1 (end of day 1):** Property 1 passes on the real guest; capture time measured; decision recorded above. If the Rust toolchain blocks progress for more than two hours, switch the Guest to AssemblyScript with the same ABI and update the project description.
- **Gate 2 (day 2):** per-step compute time measured at the default work factor. If journal replay is indistinguishable from restore, raise the work factor and say so in the UI. Do not adjust the claims.
- **If time runs short, cut in this order:** benchmark sweep (keep the single-N race), live proxy (Recorded only, labeled), Property 4, `.chrono` file drop (keep export). Never cut: crash, three-way race, fork, heatmap, Properties 1 and 2, the video and the submission form.
