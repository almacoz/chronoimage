# Design Document: Persistence and portable module (spec 2)

## Overview

Phase A reuses `exportImage` and `importImage`, the path that already has property tests, and adds a small controller that decides when to save and an abstract store that decides where. Phase B changes the image format (version 2) and adds a validation and consent step in front of `importImage`.

Nothing here touches the frozen guest, the engine, or the proxy's prompt allow-list.

## What was measured (Dec 2, 2026, before writing this)

Chrome headless via `check:ui`, 10-core laptop, frozen module, work factor 500:

| Measure | Result |
|---|---|
| `exportImage` ("save time" in the Image panel), 39 samples (steps 1–13, 3 rounds) | median 27.0 ms; steady range 18 ms (step 1) to 31 ms (step 13); 125 ms once, the first step 4 (cold) |
| Image size by step | 224 KiB (step 1) to 469.9 KiB (step 13); step 9: 409.6 KiB |
| IndexedDB write of 469.9 KiB (main thread, 20 samples) | median 2.5 ms (1.4–6.5) |
| IndexedDB read | median 0.3 ms |
| `agent.wasm` | 428,716 bytes (418.6 KiB), 0 imports, 1 memory with initial = max = 128 pages, no start section, 424,127 bytes of data; gzip 158,908 bytes |
| Uncompressed image body, step 13 | 1,917,055 bytes (header JSON 172,123; 426 payload chunks) |

Node (Vitest), 13 steps through the real API, n = 12 runs per mode, modes interleaved:

| Mode | 13 steps, median | Saves per run |
|---|---|---|
| no autosave | 507 ms (486–536) | 0 |
| save after a step, coalesced, overlapping the next steps | 511 ms (502–637) | 3 |
| save after every step, awaited | 890 ms (865–1000) | 13 |

The awaited mode adds about 383 ms over 13 saves, consistent with the 27 ms export median. Overlapping and coalescing cost almost nothing in Node, but Node has no UI round trip between steps, so this does **not** yet show what Chrome does with one step per Worker call. That is Gate A1 below.

Resume (Node, step 9, 409.6 KiB, n = 11): `importImage` verification and decompression median 16.3 ms; fresh restore median 1.7 ms; the whole call 18.3 ms.

The earlier brief said saving takes "about 40 ms"; the measured median is 27 ms. The step compute p50 is 44.0 ms, so a save is more than half a step. That is why the policy below coalesces and why Gate A1 exists.

Two behaviors found while reading the resume path (Requirement 18): after resuming step 9, "Race all three" throws an untyped error, and "fork at step 6" reports the run as not yet at step 6.

## Phase A: architecture

```
UI (React)                          Worker (runtime)
 AutosaveNotice  <── AppState.autosave ──  api.ts  ──  AutosaveController ──  AutosaveStore
 [Resume][Discard][Clear]  ── Comlink ──>  resumeAutosave / discardAutosave / clearAutosave        │
                                                                          ┌──────────┴──────────┐
                                                                    IndexedDbStore       MemoryStore (tests)
```

The controller lives in the Worker, next to the chunk store, so the image bytes (up to ~470 KiB) go from `exportImage` to IndexedDB without crossing `postMessage`. The UI receives only metadata.

### Files

- `web/src/runtime/autosave.ts`: pure TypeScript, no DOM. Types, typed errors, `AutosaveStore`, `MemoryStore`, `AutosaveController`.
- `web/src/runtime/autosaveIdb.ts`: `IndexedDbStore` over the global `indexedDB` (works in a Worker). Not imported by tests.
- `web/src/runtime/api.ts`: constructs the controller (the store comes from `Loaders`, absent in existing tests, so they behave as today), wires it to the step and edit events of the main branch, adds `resumeAutosave`, `discardAutosave`, `clearAutosave`, and `AppState.autosave`.
- `web/src/runtime/runtime.worker.ts`: passes `new IndexedDbStore()` when `indexedDB` exists, otherwise an "unavailable" store that reports why.
- `web/src/ui/AutosavePanel.tsx` and i18n copy (`{ en, es }`, `es: typeof en`).

### Interface and types

```ts
export interface AutosaveMeta {
  recordVersion: 1;
  savedAt: string;        // ISO
  step: number;
  workFactor: number;
  runLabel: 'live' | 'recorded';
  moduleSha256: string;
  imageBytes: number;
}
export interface AutosaveRecord { meta: AutosaveMeta; image: Uint8Array }

export interface AutosaveStore {
  read(): Promise<AutosaveRecord | null>;   // throws AutosaveCorruptError on a malformed record
  write(record: AutosaveRecord): Promise<void>; // one transaction; throws AutosaveQuotaError / AutosaveUnavailableError
  clear(): Promise<void>;
}

export class AutosaveUnavailableError extends Error {}  // name 'AutosaveUnavailable'
export class AutosaveQuotaError extends Error {}         // name 'AutosaveQuota'
export class AutosaveCorruptError extends Error {}       // name 'AutosaveCorrupt'
```

`MemoryStore` implements the same interface and can be told to fail (`failNextWrite(error)`, `corrupt()`), so the unit tests need no browser and no new package.

### Controller states

```
off ─(no store)→ unavailable(reason)
start ─ read ─┬─ none ───────────→ idle
              ├─ record ─────────→ pending(meta)        autosave PAUSED
              └─ error ──────────→ corrupt(reason)      autosave PAUSED, Discard offered
pending/corrupt ─ Resume ─ importImage ok ─→ idle (run replaced, notice says so)
                          └ importImage fails → corrupt(reason), run untouched
pending/corrupt ─ Discard ─→ clear ─→ idle
idle ─ trigger ─→ saving ─ ok → idle (lastSaved)  /  fail → idle (lastError, previous record kept)
```

A trigger is a completed main-branch step or a live-edit re-capture. Triggers while `saving` set a `dirty` flag; when the save ends, one more save runs for the snapshot current at that moment, so at most one save is in flight and intermediate steps are skipped (Requirement 13.4). Triggers while `pending`, `corrupt`, importing, restoring or consent-pending are ignored (13.5).

### Save policy

1. A step finishes → the controller reads the main branch's latest snapshot and calls `exportImage` (no embedded module in Phase A).
2. The export and the write are timed with `performance.now()`; the result updates `AppState.autosave.last = { savedAt, step, imageBytes, exportMs, writeMs }`.
3. The save overlaps the next step. Hashing (`crypto.subtle`) and compression (`CompressionStream`) run off the Worker's thread, so the Worker is not blocked for the full 27 ms. This is the assumption Gate A1 tests.

Autosave never blocks: `advance()` does not await it, and an autosave error is caught and turned into status, never thrown (15.5).

### Gate A1: does autosave slow a run? (measure, then decide)

After the controller works, run the 13-step path in Chrome (the existing UI drives one Worker call per step) with autosave on and off, n ≥ 10 each, interleaved, and record the medians in `docs/kiro-usage.md` and, if it is shown anywhere, in the UI as measured. Decision rule, set before measuring:

- If the median of the whole run with autosave is within the spread of the run without it, keep "save after every step, coalesced".
- Otherwise switch the trigger to "save once the Worker has been quiet for 250 ms" (debounce), and measure again. The value 250 ms is a starting point to be replaced by whatever the measurement supports.

No target is claimed beforehand (steering: no performance targets before measuring).

### Resume

`resumeAutosave()` does what dropping the same file does: `importImage(record.image, loadedModuleHash)`, then the existing path that builds the Runtime from the imported snapshot, store and log, and sets `AppState.imported`. That path already shows the measured restore time. The verification time is `ImportedImage.telemetry.timeMs`. Both are displayed (16.1).

The current in-memory run is replaced; the notice text says so before the user clicks (14.3). If `importImage` throws, the typed error name and message are shown and nothing changes.

### Failure matrix

| Event | Autosave | The app |
|---|---|---|
| `indexedDB` undefined, or `open` errors or is blocked | `unavailable(reason)`, neutral notice | everything else works |
| write throws `QuotaExceededError` | keeps previous record, status shows the reason | keeps running; retries at next trigger |
| any other write error | same, with the error's message | same |
| record has wrong shape or `recordVersion` | `corrupt`, Discard offered | untouched |
| `importImage` rejects the bytes | `corrupt(reason)` with the typed error name, Discard offered | untouched |
| two tabs of one profile | last writer wins | each tab shows its own state; the README says so |

### UI

- A compact status line in the Image panel and, while a record is pending, a notice at the top of the page (above the guided demo) with step, time, size, work factor, label, "replaces the run in memory", Resume and Discard.
- "Clear saved state" is always rendered in the Image panel; disabled when there is nothing to clear.
- The three places that say "lost on reload" (`ImagePanel` `reload`, `App` `limits`, `Notifier`) change to: "The main branch's latest step is autosaved in this browser; earlier snapshots, forks, the Transcript and race results are not. Save an image to keep more or to move it."
- `reload-warning` stays but is rewritten; the `check:ui` assertions for it are updated.

### Phase A tests

Unit (Vitest, `MemoryStore`): a step triggers a save; two triggers during one save produce exactly one more save, of the latest step; a pending record writes nothing and Discard resumes writing; `failNextWrite(quota)` keeps the old record and does not throw; a corrupted image makes Resume fail with the typed error, leaves the run and slot as they were, and offers Discard; a malformed record is reported as corrupt; the saved record contains no key-like string (`sk-or-`, `Bearer`); resume gives the same final memory hash as an uninterrupted run (a property over random resume steps, as in the existing replay properties).

`check:ui` (Chrome, real reload, one fresh browser context per scenario): (1) Run to step 9, reload, notice shows step 9, Resume, Run to the end, final hash equals an uninterrupted run's; (2) reload, Discard, slot empty, new run saves again; (3) IndexedDB unavailable (the page's `indexedDB` is removed before load with `Page.addScriptToEvaluateOnNewDocument`), the neutral notice shows and a full run still completes. Both themes.

Requirement 18 gets its own unit tests (race after resume gives `InvalidAction`; the fork step message names the resumed step).

### Requirement 18 fix

`runRace` needs the prompts of every effect before the cursor and a resumed run has none. Smallest honest fix: `api.race` checks `rt.stepRecords()` covers the steps before the crash step and, if not, throws `InvalidAction("The steps before N are not in this image, so cold restart and journal replay cannot be rebuilt; run from the start to race.")`. The UI disables "Race all three" with the same reason. The fork-editor message reads "This run starts at step N (resumed from an image)" when `state.imported` is set and the chosen step is lower.

## Phase B: architecture

### Format version 2

Version 1 body: `u32 headerLen | header JSON | payload chunks | SHA-256 trailer`.
Version 2 body: `u32 headerLen | header JSON | payload chunks | module bytes | SHA-256 trailer`.

The header gains `module: { bytes: number }` and `version: 2`. The existing digests need no change to cover the module: the gzip FEXTRA digest covers the whole compressed stream, and the trailer covers the whole body. Import adds one more check: SHA-256 of the module bytes equals `header.moduleSha256`. The existing payload-size check becomes `payloadBytes + moduleBytes`. Version 1 keeps its code path unchanged; the dispatcher reads `version` and calls the matching reader. No existing check is removed or reordered; the outer digest is still the first thing verified.

Export: downloads write version 2 (the module is the one actually running, so a foreign run exports its own). Autosave writes version 1 while the active module is the loaded one (saves ~159 KiB per write, measured as gzip size of the module) and version 2 only when it is not (19.6).

### Validation pipeline (before anything executes)

```
file ≤ 16 MiB  →  outer digest  →  inflate with a running size cap  →  trailer digest  →  header
→ if moduleSha256 == loaded: today's path
→ else if v2 with module: inspectModule(bytes) ── all checks pass ──→ PendingConsent
                                                                      └─ any fails → ModuleRejected (nothing changes)
→ else: ModuleMismatch (as today)
```

`inspectModule` is a small pure TypeScript walk over the WebAssembly binary sections (about 40 lines, no dependency): section ids and sizes; the import section must be absent or empty; the start section (id 8) must be absent; exactly one memory entry with the "has maximum" flag only (not shared, not 64-bit), initial = maximum, ≤ 128 pages; every name in `guest.ts` (`REQUIRED_EXPORTS`, exported for this) must be exported with its kind; extra exports are allowed (the frozen module exports three more). After the walk, `WebAssembly.validate` is called; compiling is only done after consent. I rely on a hand-written section walk because the JavaScript API cannot report a memory's maximum.

### Caps (proposed, with reasons)

| Cap | Value | Reason |
|---|---|---|
| module size | 1 MiB | frozen module is 418.6 KiB; this leaves 2.4× room for another build of the same agent |
| memory | 128 pages (8 MiB), initial = max | the frozen module's size; the UI and manifest assume fixed memory |
| inflated image | 16 MiB | at most 8 MiB of payload, 1 MiB of module, and a header (172 KiB measured at step 13; 4 MiB allowance) |
| dropped file | 16 MiB | compressed data cannot meaningfully exceed the inflated cap; checked from `File.size` before reading |

`gunzipChecked` currently reads the whole stream with `Response.arrayBuffer()`. It becomes a reader loop that counts bytes and aborts with `ImageFormat` when the cap is exceeded, so a compressed bomb is stopped early. The caps are constants in one module, raised only with a measured reason.

### Consent

`openImage(bytes)` (new) returns either the same result as `importImage` or `{ kind: 'needs-consent', pending }`; `importImage` keeps its current contract for same-module images, so existing callers and tests do not change. The Worker holds the pending, verified-but-not-executed import (`ImportedImage` plus module bytes) under a token. `confirmForeignModule(token)` is the first moment the module is compiled and instantiated; `cancelForeignModule()` or opening another file drops it. While pending, autosave is paused (21.5). The notice text is stated in 21.2. It does not say "sandboxed against CPU use": a module can loop forever inside a step, and Pause only works between steps (measured earlier in Chrome). A watchdog would need a separate Worker per foreign module; that is future work and is written in the README Limits.

After confirmation: instantiate, `restore` the snapshot into the fresh instance, parse the state block, and only then replace the main run. A failure at any of these discards the instance and leaves the current run intact (20.3).

### A module-aware runtime

`api.ts` today keeps one `module` and one `hash`. They become `active = { module, hash, bytes, foreign }`; `boot()` ("New run") sets `active` back to the bundled module. `Runtime.fork`, the race and the coverage checks already use the runtime's own module reference, so they follow the active module without change. `fixtureInfo().moduleMatches` compares the fixtures' module hash with `active.hash`, so a foreign module automatically gets the existing "Needs Live" message (22.1).

`verifyTermLayout` currently returns unavailable for any hash but the frozen one. For Phase B it is gated by the check itself: run one real step on a fresh instance of the active module and compare the term table read at the known offset with that module's own state block; editing is enabled only if they match, otherwise the Inspector is read-only with the reason (22.3). The frozen module still passes it.

### The proxy (decision to keep)

The proxy forwards only prompts that match the frozen guest's templates (`PROMPT_PATTERN`). A foreign module whose prompts differ will get `prompt_not_allowed`, the router will mark Live unavailable for the session and fall back to Recorded, which has no fixture for it, and the run stops with `LiveRequired`. This is the cost of the key protection: opening the allow-list would let a file spend the owner's credit on arbitrary prompts. The spec keeps the proxy as it is and makes the UI say why the run stopped (22.2). A foreign module that happens to produce the same prompt templates can use Live.

### Test modules

- Same code, different hash: the frozen `agent.wasm` with a custom section appended (`id 0`, a name and some bytes). It validates, behaves identically, and has another SHA-256. Used for the real test (23.2): the page's bundled module is served as this variant (Chrome `Fetch.fulfillRequest` interception in `check:ui`, no production code change), and the image is exported by the frozen module.
- Malformed cases for the property tests are built in the test with a small byte builder (LEB128 helpers): a module with an import, with a start section, with a growable memory (max absent or larger than initial), missing an export, an export of the wrong kind, over the size cap.

### Phase B file list

`image.ts` (v2 reader/writer, inflate cap, `ModuleRejectedError`), `moduleInspect.ts` (new), `api.ts` (`active`, `openImage`, `confirmForeignModule`, `cancelForeignModule`), `ConsentNotice.tsx` (new), i18n copy, `scripts/ui-check.mjs`, tests.

## Risks and limits (stated, not hidden)

- **A foreign module can burn CPU.** It has no imports, so no network, DOM, storage or key; but a loop inside `step` cannot be interrupted. Consent text and README say so. No guarantee is claimed.
- **Images are not signed.** Integrity digests are inside the file, so anyone can produce a file that passes them. Consent exists because of this; the README already says it.
- **One slot, shared by tabs of a profile.** Last writer wins. A private window or another browser has its own slot, which fits the demo's "move it to a private window" story.
- **Only the latest step survives a reload.** Earlier snapshots, forks, Transcript, race results and the in-memory chunk history are gone after a reload. The UI says so.
- **Resuming replaces the run in memory.** The notice says so before the click.
- **Autosave after a deploy that changes `agent.wasm`.** Phase A cannot resume such a record (`ModuleMismatch`, Discard offered). Phase B's version 2 autosave for foreign modules does not fix this for the bundled module; whether to embed always is an open decision below.

## Open decisions for the author

1. Keep Requirement 18 (race and fork messages after a resume) inside this spec? It is a defect in the path Resume uses. Default: yes.
2. Autosave embeds the module only for foreign modules (default), or always? Always costs about 159 KiB more per write (gzip size of the module) but lets a record survive a deploy that changes the module.
3. Reject modules with a start section (not in the original brief; it runs code at instantiation, before consent)? Default: yes. The frozen module has none.
4. The proxy stays closed to unknown prompts (default). A foreign module with different prompts then cannot run new steps.
5. Phase B caps as in the table above.
6. Your uncommitted changes in README, `App.tsx`, `index.css`, `Header.tsx` and `reveal.ts` (dated today, not made in this spec's work): Phase A edits the README Limits and `App.tsx`. Commit or stash them first so the two sets of changes do not mix.
