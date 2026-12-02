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

### What the prompts contain (measured Dec 2, frozen guest, wf 500)

The term table and the edge list are never reset, so each prompt's 10 terms are the top 10 over **everything read so far**, not over the current segment. Vocabulary: 1,612 terms after segment 1, 6,827 after segment 12. Jaccard overlap of the term sets of consecutive prompts: strategy 0 min 0.43, median 0.67, max 0.82 (n = 11), step 1 vs step 12 0.18, 23 distinct terms over the 12 prompts; strategy 1 min 0.54, median 0.82, max 1.00 (three consecutive pairs identical), 21 distinct terms. The prompt asks for a theme ("Describe theme in max 25 words"), so Requirement 1.2's "one-sentence summary" is, precisely, a one-sentence theme from the current top terms; the UI and README say that.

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
- **capture(memory, branch)**: incremental after Gate 1 (see the decision below). Each branch has a shadow baseline `{ bytes: 8 MiB owned copy, hashes: one SHA-256 per chunk }` with the invariant `SHA-256(bytes[i]) === hashes[i]`. With a valid shadow: compare memory to `bytes` word by word, copy and hash only the chunks that differ, reuse `hashes[i]` for the rest. Without one (first capture, evicted, shape mismatch): copy all memory and hash every chunk. Dirty = hash differs from the branch's previous snapshot. Telemetry: time, dirty count, new payload bytes, manifest bytes, plus mode (`full`/`incremental`), hashed chunk count, scan time, hash time.
  - **Snapshot = memory at call time.** Everything that is hashed or kept is copied synchronously before the first `await`; later mutation of the live memory cannot reach the snapshot, the store or the shadow.
  - **Commit order (fixed):** (1) scan and copy, synchronous; (2) SHA-256 + `ChunkStore.put` of the copies (idempotent; on failure only orphan chunks remain and the next capture retries); (3) build the manifest and record it as the branch's last snapshot (the logical commit); (4) write the copies into the shadow. If (4) fails, the shadow is dropped and the next capture on that branch is full.
  - **Manifest is mode-independent:** same fields and same bytes in full and incremental mode. Incremental is an Engine implementation detail, never visible in a snapshot or an image.
  - **Shadows are an evictable LRU cache** (`maxBaselines`, default 4: main run, two fork branches, one spare). A miss costs one full capture, never correctness. The per-branch hash list is kept outside the cache, so dirty counts (and the heatmap) stay correct after an eviction. `maxBaselines: 0` disables incremental capture (used by the differential tests).
  - **Restore with a branch id** makes the restored memory that branch's baseline (it is byte-identical to the snapshot), so the first capture after a restore is incremental too.
  - **One operation per branch at a time:** a concurrent capture or restore on the same branch throws `CaptureInProgress`.
- **restore(snapshot, target)**: if target is the live instance with a known current snapshot, write only chunks whose ids differ; otherwise instantiate a fresh module and write every chunk. Set step and cursor. Failure discards the instance.
- **fork(snapshot, n)**: n branches, each pointing at the same snapshot id; branches own their own instance, snapshots and log suffix. No chunk copying (the store is shared).
- **Image (.chrono)**: header JSON (version, module SHA-256, step, cursor, chunk table with hashes) + chunk payloads (non-zero only) + effect-log prefix, gzip-compressed with `CompressionStream`. Import recomputes every chunk hash and the module hash before touching any instance.
  - **As built (Task 15, Dec 2)**: one gzip stream of `u32 header length | header JSON | distinct non-zero chunks | SHA-256 of all of it`. The header holds format and version, module SHA-256, step, effect-log cursor, strategy, work factor, chunk size, the zero-chunk hash, the manifest (one hash per chunk), the payload hash list and the effect log `[0, cursor)`. The gzip header is canonical and carries, in a standard FEXTRA subfield `CI`, the SHA-256 of everything after the header; `gunzip` still reads the file. Import checks, in order: gzip prefix byte for byte, compressed-stream digest, decompression (CRC-32 and length), content digest, format, version (`VersionMismatch`), module hash (`ModuleMismatch`), chunk size, zero hash, every payload hash, every manifest entry, the effect log; then it builds a new store and only then replaces the run (`IntegrityError` / `ImageFormat` otherwise, nothing changed).
  - **Why the compressed-stream digest**: the tamper property (any single-byte corruption must be rejected) failed on its first full run. Flipping bits 1–7 of the last deflate byte left the decompressed content, gzip's CRC and every SHA-256 unchanged, because those are padding bits a decoder ignores. Hashing the content alone cannot see them, so the digest now covers the compressed bytes too; the property and an exhaustive check of every bit of the header, the last deflate byte and the gzip trailer pass.
  - **Sizes (Node, default path)**: 229,354 B at step 1 to 481,161 B at the final answer (369–426 payload chunks; the rest are zero chunks, not stored); step 9: 419,476 B. The per-step delta in the in-memory store is 1.04–1.05 MiB uncompressed; the two numbers measure different things and the UI shows them separately (Requirement 7.4).
- **Capture cost gate**: hashing 8 MiB per step must stay small relative to step compute. If measured capture time is too high, switch to a retained previous-memory copy for dirty detection (compare words, hash only changed chunks) or reduce the heap to 4 MiB. Decide by measurement, record the decision here.

### Gate 1 decision (Dec 1, 2026)

**Decision: keep Rust and 8 MiB; adopt the retained-copy incremental capture; hash with Web Crypto SHA-256 issued concurrently (`Promise.all`).** No AssemblyScript fallback: the Rust guest builds, has no imports, and Properties 1 and 2 pass against it. The 4 MiB option was rejected because Requirement 1.4 fixes the memory at 8 MiB.

**Hashing: Web Crypto, not `@noble/hashes`.** The steering originally named synchronous `@noble/hashes`. Measured on 8 MiB (2048 chunks of 4 KiB), median 19.40 ms with concurrent `crypto.subtle.digest('SHA-256')` calls vs 51.02 ms with synchronous `@noble/hashes` (table below, n = 24), so the Engine uses Web Crypto and `tech.md` now says so. Both produce identical digests (asserted in the gate). Constraint: browsers expose `crypto.subtle` only in a secure context (https or localhost); `sha256Hex` throws a clear error otherwise. Vercel serves https and `npm run dev` serves localhost, so both qualify.

Measured in Node v24.18.0 (V8) with `npm run gate1` against the real `agent.wasm`, work factor 10. These are not browser numbers; the browser figures come from the benchmark view (tasks 14 and 16). Raw samples are printed by the gate as JSON.

Phase 0, the previous implementation (sequential `await` per chunk), 2 runs × 12 safepoints (n = 24):

| Measurement | min | p50 | p95 | max (ms) |
|---|---|---|---|---|
| Engine capture, full 8 MiB | 33.52 | 41.07 | 84.28 | 172.49 |
| Guest step compute | 5.14 | 18.95 | 37.65 | 89.94 |
| SHA-256, 2048 sequential Web Crypto calls | 34.18 | 39.53 | 56.87 | 70.48 |
| SHA-256, 2048 concurrent Web Crypto calls | 15.63 | 19.40 | 24.68 | 41.13 |
| SHA-256, one 8 MiB Web Crypto call (reference only) | 4.00 | 4.30 | 5.05 | 5.16 |
| SHA-256, 2048 synchronous `@noble/hashes` calls | 49.55 | 51.02 | 58.80 | 118.11 |
| Compare 8 MiB, byte loop | 64.27 | 64.94 | 67.90 | 76.48 |
| Compare 8 MiB, 32-bit word loop | 2.08 | 2.12 | 3.94 | 4.06 |
| Copy 8 MiB (`slice`) | 0.26 | 0.29 | 0.35 | 0.55 |
| Dedup lookups, 2048 | 0.30 | 0.35 | 0.42 | 0.46 |
| Manifest JSON + UTF-8 encode | 0.25 | 0.26 | 0.34 | 0.37 |

Dirty chunks per step: 203–205 of 2048 (p50 204, p95 205). Manifest: 137,262 bytes.

What phase 0 showed: SHA-256 was the cost, and most of it was per-call overhead (one 8 MiB call takes about a ninth of 2048 sequential 4 KiB calls), which is why concurrent calls halve it. A single large call cannot be used, because Web Crypto returns one digest per call and the store needs one per chunk. Synchronous `@noble/hashes` was slower than Web Crypto here, so it was not adopted. A byte-by-byte comparison would cost more than the hashing it saves; the word loop does not.

Phase 1, the new implementation, interleaved with a full-mode engine on the same memory, 2 runs × 2 strategies × safepoints 2–12 (n = 44):

| Measurement | min | p50 | p95 | max (ms) |
|---|---|---|---|---|
| Full capture (concurrent hashing) | 17.74 | 21.04 | 28.81 | 31.30 |
| Incremental capture | 4.47 | 6.09 | 10.16 | 17.15 |
| ↳ scan (compare + copy dirty) | 2.12 | 2.28 | 4.28 | 4.76 |
| ↳ SHA-256 + store, dirty only | 1.96 | 2.41 | 6.08 | 11.98 |
| Guest step compute | 5.09 | 18.63 | 37.29 | 38.12 |

- Incremental was faster than full on the same step in 44 of 44 samples (ratio p50 0.25, max 0.74), and cheaper than the step's compute in 39 of 44.
- Chunks hashed per incremental capture: 204–205, equal to the dirty count in every sample.
- First capture of a run is still full: 19.89–55.49 ms (n = 4). With a capture at every step (Requirement 2.1), that is 1 full and 11 incremental captures per 12-step run.
- First capture after a restore with a branch id is incremental: 4.70–6.54 ms, 204 chunks hashed (n = 4).
- **Worst case, bounded regression.** Synthetic 8 MiB with every chunk changed in its last byte, n = 20: incremental p50 27.19 ms, full p50 24.06 ms; incremental was slower in 16 of 20 rounds (scan 3.26–9.30 ms). Incremental pays the scan on top of the same hashing, so it is never better than full when everything changes. The real guest dirties about 10% per step, far from this case.

**Memory cost:** one 8 MiB shadow per cached branch, at most `maxBaselines` (default 4, so 32 MiB), plus the per-branch hash list. Not yet measured on mobile Safari; if it is a problem there, lower `maxBaselines`, since a miss only costs a full capture.

**Open, not decided here:** the manifest stores hex SHA-256 strings in JSON (137,262 bytes for 2048 chunks) instead of the 4 B per chunk `Uint32Array` of chunk ids sketched above. This affects the delta-size figure of Requirement 7.4 and is left for Task 15 (image format).

### Gate 2 decision (Dec 2, 2026)

**Decision (approved by the author): default `work_factor` = 500.** A design choice, not a performance claim: it makes the work clearly larger than the snapshot overhead, makes replay-versus-restore a meaningful comparison, and keeps a full 12-step replay watchable.

Before choosing, Gate 2 found three defects in the guest (quadratic duplicate-edge scan, top 10 over 256 slots, identical strategies); they were fixed in one guest commit and everything below is measured on the fixed guest.

Per-step compute, headless Chrome 158, production build, module Worker, 10 cores, observed timer resolution 0.1 ms; n = 5 per work factor, one warm-up pass discarded, work factors interleaved. Raw samples come from `npm run gate2:browser` (and `npm run gate2` for Node).

| wf | step 1 | step 6 | step 12 | step p50 (2–12) | 12-step total p50 [min–max] | incremental capture p50 [min–max] | first capture p50 |
|---|---|---|---|---|---|---|---|
| 1 | 0.6 | 0.9 | 1.1 | 0.9 | 10.1 [10.0–10.7] | 4.4 [3.8–9.8] | 19.2 |
| 10 | 0.9 | 1.7 | 2.3 | 1.7 | 19.8 [19.3–21.5] | 4.5 [3.9–8.2] | 18.0 |
| 50 | 2.3 | 4.8 | 7.1 | 5.3 | 59.4 [58.0–59.9] | 4.5 [3.8–9.1] | 17.1 |
| 100 | 3.4 | 8.9 | 14.1 | 9.7 | 107.0 [104.7–108.1] | 4.5 [3.9–7.2] | 16.4 |
| 250 | 7.3 | 20.3 | 32.2 | 22.5 | 249.7 [246.9–271.6] | 4.5 [4.0–8.8] | 17.0 |
| **500** | **13.5** | **38.9** | **62.9** | **44.0** | **479.0 [468.0–486.1]** | **4.4 [3.9–8.5]** | **17.5** |
| 1000 | 26.3 | 74.7 | 124.1 | 78.6 | 904.3 [888.0–926.7] | 4.4 [3.9–8.8] | 17.6 |

(ms; step columns are medians.) Node v24.18.0, same grid: 12-step totals p50 10.5 / 19.0 / 51.0 / 94.1 / 213.6 / 414.5 / 767.3 ms, incremental capture p50 5.4–5.7 ms.

- The 12-step total fits `16.4 ms + 897 ms per 1000 rounds per step` in Chrome (least squares on the medians, r = 0.9997; Node `16.5 + 761`, r = 0.9994): a small fixed base plus a cost proportional to `work_factor`. Within a run, the cost per step grows with the accumulated edges (step 12 ≈ 4.7× step 1 at wf 500).
- Dirty chunks per step: 267–268 of 2048 (the 256 KiB edge set is touched every step), so the incremental capture costs about the same at every work factor.
- Capture / compute (medians, steps 2–12, Chrome): 4.89 at wf 1, 0.85 at wf 50, 0.46 at wf 100, 0.20 at wf 250, **0.10 at wf 500**, 0.06 at wf 1000. Below about wf 50 a snapshot costs as much as or more than the step it protects.
- Strategies at wf 500: top-10 lists differ on 12 of 12 steps, term sets on 10 of 12; 12 distinct prompts per run for both strategies.

Fresh-instance restore on the fixed guest (instantiate on the compiled module, then `Engine.restore` full write of all 2048 chunks plus the branch baseline copy, as the Runtime does), headless Chrome 158, production build, module Worker, wf 500, n = 5 per snapshot for all 12 snapshots, one warm-up pass discarded, interleaved; every restored memory hash matched:

| | p50 | min–max (ms) |
|---|---|---|
| instantiate | 0.10 | 0.00–0.30 |
| write (resolve + 2048 chunks + baseline) | 2.20 | 1.70–8.10 |
| **total** | **2.35** | **1.80–8.30** |

(n = 60. Timer resolution 0.1 ms, so the instantiate figure is at the resolution limit.) Replaying to the default crash point at step 6 sums to about 160 ms of compute (derived from the per-step medians above), so restore and journal replay differ by about two orders of magnitude in this environment.

### Freeze (Dec 2, 2026)

- **Guest module SHA-256:** `8bc4dab7ee6c4eff183ad987e426d4f0e24a8c6b8689dcf27a5714d35e4e7be7` (`web/public/agent.wasm`, 428,716 bytes, state layout v2), git tag `guest-frozen`.
- **Default `work_factor`:** 500 (`web/src/runtime/defaults.ts`).
- Fixtures are recorded only against this module and this work factor and store both. Any change to the guest, or a different work factor, invalidates them; Recorded mode must then say it needs Live.

## Effects

```ts
interface LogEntry {
  seq: number; kind: 'llm';
  requestHash: string;                 // SHA-256 of the prompt bytes
  response: string;
  usage: { inputTokens: number; outputTokens: number } | null; // null = provider did not report it; UI shows "n/a", never an estimate
  latencyMs: number;
  origin: 'live' | 'recorded';
  model: string;                       // id reported by the provider
  capturedAt: string;
  // As reported by the provider, else null (UI: "n/a"). Never computed or estimated.
  provider: string | null;             // upstream that answered (OpenRouter `provider`)
  finishReason: string | null;
  cost: number | null;                 // usage.cost (OpenRouter: USD credits)
  reasoningTokens: number | null;      // usage.completion_tokens_details.reasoning_tokens
}
```

- **Replay**: entries with seq below the cursor are served from the log after verifying the request hash.
- **After the cursor**: Recorded fixtures keyed by `(seq, request hash)` by default; the Live executor (POST `/api/llm`) only when the user toggles Live, with automatic fallback to Recorded. A miss with no live access raises `LiveRequired`.
  - *Why seq is part of the key (Task 6):* the pre-fix guest asked the identical question at steps 8 and 9 at work factor 1 (measured), so a hash-only key would have served one recorded answer, with its usage and latency, for both. The fixed guest (Gate 2) asks 12 distinct questions per run at work factors 1, 10, 100 and 1000 for both strategies, but nothing guarantees that, so each occurrence keeps its own recorded answer.
- **Runtime step model (Task 6)**: `advance()` (1) resolves the pending effect: from the log if one exists at the cursor (request hash verified, else `NonDeterminismDetected`), otherwise from the router, appending to the log immediately so a response is never requested twice; (2) writes it and calls `step()`; (3) captures the safepoint. The cursor moves only after the capture. A snapshot therefore contains the guest with its pending request, and the guest's `last_result()` export (kept in linear memory) tells a restored runtime the prompt length.
- **Run status**: `blocked` = an error before the guest ran (`LiveRequired`, `NonDeterminismDetected`, oversized response); guest memory is unchanged and `advance()` can be retried, for example after turning Live on. `failed` = an error during or after `step()`; only a restore leaves it.
- **Run label**: Live only if every consumed effect came from the live provider; one recorded effect (for example after a fallback) labels the run Recorded.
- **Proxy contract** (`api/llm.ts`, Task 7): `POST /api/llm { prompt }` → `200 { text, model, provider, finishReason, usage: { inputTokens, outputTokens } | null, cost, reasoningTokens }`, or `4xx/5xx { error: { code, message } }`. `model` is the id the provider reports, not the configured value; `provider`, `finishReason`, `cost` and `reasoningTokens` are copied when present and valid, else null. Any non-200, a network error or a malformed body counts as live unavailable; the proxy's `code: message` becomes the fallback reason shown to the user. The browser sends only the prompt.
- **Deployed fixtures**: `web/public/fixtures/recorded.json` (`{ formatVersion: 1, entries: [{ seq, requestHash, prompt, response, usage, latencyMs, model, capturedAt, provider, finishReason, cost, reasoningTokens }] }`, the last four and `usage` may be null).
- **Recorded fixtures (Task 8, Dec 2, 2026)**: `npm run record:fixtures` starts the Vite dev server (whose dev-only `/api/llm` reads the repo-root `.env.local`), runs the default demo path through the Live executor and writes `web/public/fixtures/recorded.json` only after every answer passed validation and an offline replay of the set reproduced every run's final memory hash. Recorded on Dec 2, 2026 (05:40 UTC) against module `8bc4dab7…7be7` at work factor 500: 18 entries, model `qwen/qwen3.8-flash`, provider "Alibaba", `finish_reason` "stop" and 0 reasoning tokens on all 18, usage and cost reported on all 18 (1,094 input and 439 output tokens in total; cost as reported 0.00037043), measured latency 1,044.7–2,111.0 ms.
  - Base run (strategy 0): 12 provider calls. Fork at step 6, strategy 1: 6 calls (seq 6–11). Its first effect (seq 5) is the question the base run had already asked before the fork, so the base answer is reused. Fork at step 6, strategy 0: 0 calls, because it restores the same memory with the same strategy and asks exactly the base questions; a second, different answer for the same `(seq, request hash)` would be rejected by the fixture validator anyway.
  - Crash recovery at any step (cold restart, journal replay, restore) needs only the base run. `src/fixtures/offline.test.ts` runs the base run, crash and restore at every step 1–13, cold restart and journal replay at every step, and both fork branches from step 6 with no live executor at all.
- **Fixture recorder rule (Task 8)**: every response is validated before anything is written: non-empty content, `finishReason === "stop"`, and `reasoningTokens` 0 or null. The first response that fails aborts the whole recording with a clear error; a bad response is never recorded, and no partial fixture file is written. It ships empty until Task 8 records real responses; the loader rejects a non-JSON reply so an SPA fallback page is never mistaken for an empty set, and the validator rejects empty responses.
- **Recorded coverage is checked, not guessed (Dec 2).** At a non-default work factor the Worker runs the demo path offline at boot and records where it first needs an unrecorded answer; the notice names that step. Measured on the frozen guest: wf 100, 250, 1000 are fully covered (base run, crash recovery and both fork branches); wf 1 and 10 cover the base run, but the strategy-1 branch asks an unrecorded question at step 8. Race in headless Chrome, crash at 9, n = 5: wf 250 cold 192.7 ms, replay 201.1 ms, restore 2.5 ms; wf 1000 cold 565.8 ms, replay 541.9 ms, restore 2.6 ms (all hashes matched).
- **Fixtures depend on the guest and the work factor.** A fixture key contains the request hash, the request hash is the hash of the prompt, and the prompt is computed by the guest from its term state, which depends on the guest build and on `work_factor`. Measured on the frozen guest: strategy-0 prompts (ranked by degree) are identical at every work factor tried (1 to 1000); strategy-1 prompts (propagated score) match the wf-500 ones for wf ≥ 250 but differ at low values (wf 10: 8 of 12 steps differ). So a non-default work factor may or may not find recordings, depending on the strategy. So fixtures are valid only for one frozen guest module and one work factor. Order (decided Dec 1): Gate 2 picks the default work factor, then the guest and that work factor are frozen, then fixtures are recorded. Any later guest change invalidates them. In Recorded mode, choosing another work factor in the UI must say clearly that it needs Live, because no recording matches it.
- **Why Recorded is the default**: the Official Rules require the app to stay available free and unrestricted through January 29, 2027, so it must never depend on a paid key or a spend cap. Fixtures are real captured responses, labeled as such.
- **Fixtures**: produced once by the author through the Live path: base run (12 steps), plus the strategy-0 and strategy-1 suffixes from the default fork point. Stored in `fixtures/` with capture date and model id.
- **Proxy** (`api/llm.ts`): one OpenAI-compatible chat-completions client, OpenRouter by default. Env: `LLM_API_KEY`, `LLM_BASE_URL` (default `https://openrouter.ai/api/v1`, https required except localhost), `LLM_MODEL` (required, no default), `LLM_DISABLED` (kill switch: any value except empty, `0`, `false`, `no`, `off`). Fixed `max_tokens` 128, request body cap 2 KiB (checked by header and by actual bytes), POST only, 25 s upstream timeout, `cache-control: no-store`.
  - **Model (author decision, Dec 1)**: `qwen/qwen3.8-flash` through OpenRouter, set in `LLM_MODEL`. It is a reasoning model, so every request sends `reasoning: { enabled: false }`, kept in the single constant `REASONING`. The author verified it manually with curl: `finish_reason` "stop", 26 completion tokens, 0 reasoning tokens, provider "Alibaba".
  - **Usage**: `prompt_tokens` → `inputTokens`, `completion_tokens` → `outputTokens`, values unchanged. If either is missing or not a non-negative integer, `usage` is null; it is never estimated.
  - **Unusable completions are typed errors, never fixtures or log entries**: `finish_reason: "length"` → `truncated_completion` (even with partial text; the message cites the provider-reported reasoning tokens when present and says reasoning models can spend the whole 128-token budget), empty or whitespace text → `empty_completion`, non-string content → `missing_content`, no model id → `missing_model`. The Live executor also rejects empty text, and the fixture validator rejects empty responses.
  - **Other codes**: `disabled` 503, `not_configured` 503, `request_too_large` 413, `bad_request` 400, `method_not_allowed` 405, `upstream_credit_limit` 402, `upstream_rate_limited` 429, `upstream_timeout` 504, `upstream_unreachable` / `upstream_error` / `upstream_bad_response` 502.
  - **Key custody**: read only from the environment, sent only in the upstream `Authorization` header, never logged (the proxy has no logging), and every outgoing body is scrubbed of the key even if the provider echoes it.
  - **Local runs**: `npm run dev` mounts the same handler at `/api/llm`, reading `LLM_*` from the repo-root `.env.local` (gitignored; `.env.example` lists the names). Only the `LLM_` prefix is loaded and nothing reaches the client bundle.
  - **Spend cap**: an OpenRouter per-key credit limit (the provider answers 402 when it is reached, mapped to `upstream_credit_limit` and a fallback to Recorded). That, not code, is the real cap.
  - **Public-endpoint guard (Dec 2, author request)**: a POST is forwarded only if `Content-Type` is `application/json` (a CORS-simple `text/plain` body gets 415, so cross-site pages cannot skip the preflight), there is no cross-origin `Origin` and no `Sec-Fetch-Site` other than `same-origin`/`none` (403 `origin_not_allowed`), and the prompt matches `PROMPT_PATTERN`, the frozen guest's two templates with 1–10 lowercase terms of 3–31 letters, at most 512 characters (400 `prompt_not_allowed`, prompt not echoed). No CORS headers are ever sent. Upstream error bodies are no longer echoed; only the status is reported. Tested: every prompt the frozen guest generates (both strategies, wf 1–1000, 44 distinct) and every recorded one passes; a fast-check property shows random strings are never forwarded unless they match.
  - **Live status**: `GET /api/llm` → `{ live, code }` with no upstream call. The Worker asks at boot; if Live is off, not configured or the proxy is missing (the static preview answers 404), the Live toggle is disabled with the reason. A live call that fails also disables the toggle for the session (the run falls back to Recorded). Production starts in Recorded with Live off.
  - **Remaining exposure**: anyone can still send allowed-template prompts from a non-browser client until the credit limit is reached; each call is bounded by 128 output tokens and a prompt of at most 512 characters, and the kill switch stops it.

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

~~A second view, Benchmark, runs the sweep.~~ Cut on Dec 2 (author): the recovery race repeats each strategy (default 5) and shows the median and range instead. A short guided path executes the real operations in sequence for the video.

**As built (Tasks 9–12, Dec 2):**
- The UI drives a run one Worker call per step, so Pause only stops issuing calls. A single long `run()` call inside the Worker did not see a pause message until it finished (measured in headless Chrome: pause clicked at 5 ms, run still finished all 13 steps).
- Timeline cells show, per step: guest compute, changed chunks and changed bytes (changed chunks × 4 KiB). Step 1 has no previous snapshot, so it shows the bytes it stored instead. The inspector adds capture time and mode, new stored bytes, manifest bytes and chunks hashed. Nothing is summarized as "small".
- The race is run against the crashed run's surviving storage: cold restart (fresh runtime, steps 1..N, answers served from the recorded log, so the measured time is compute and capture only), journal replay (fresh runtime, log with hash checks) and restore (instantiate + full write). n per strategy is chosen in the UI (default 5), one warm-up pass is discarded, the order rotates each pass, every sample ends with a memory-hash check against snapshot N. The LLM wait, tokens and cost a real cold restart would re-spend are shown as derived from the recorded latency, usage and reported cost.
- Measured on the default path: the two fork branches end with 4 of 2,048 chunks different (I/O buffer, config, state block and summaries; both strategies process the same text into the same term table, only ranking and prompts differ). The heatmap shows that as it is.
- `npm run check:ui` builds the production bundle and walks this path in headless Chrome with a clean profile, failing on any console error.

## Benchmark protocol

Sweep over configurable N; per point: fresh instance, warm-up runs discarded, strategies interleaved, n repetitions (default 10). Sub-resolution operations are batched and divided; the observed timer resolution is reported. Output: raw samples, p50, p95, min, max, n, environment, hash-check results, JSON export. p95 flagged unreliable below n = 20.

## Error handling

| Error | Meaning |
|---|---|
| `NotAtSafepoint` | capture requested mid-step |
| `CaptureInProgress` | a capture or restore is already running on the same branch |
| `ModuleMismatch` / `VersionMismatch` | image does not match the running module or format |
| `IntegrityError` | chunk, table or module hash check failed |
| `NonDeterminismDetected` | replayed request hash differs from the log |
| `LiveRequired` | no live access and no matching fixture |
| `LiveUnavailable` (proxy `code`) | the live path failed; the Runtime falls back to Recorded and shows the proxy's message, e.g. `truncated_completion` |
| `RuntimeBusy` | a step or restore is already running in the Runtime |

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
- **Gate 2 (day 2, before recording fixtures):** measure per-step compute and choose the default work factor so that a step costs a visible amount of time (if journal replay is indistinguishable from restore, raise it and say so in the UI; do not adjust the claims). Then freeze the guest module and the default work factor, and only then record fixtures (Task 8). Moved ahead of Task 8 on Dec 1 because fixtures are keyed by request hash, which depends on both.
- **If time runs short, cut in this order:** benchmark sweep (keep the single-N race), live proxy (Recorded only, labeled), Property 4, `.chrono` file drop (keep export). Never cut: crash, three-way race, fork, heatmap, Properties 1 and 2, the video and the submission form.
