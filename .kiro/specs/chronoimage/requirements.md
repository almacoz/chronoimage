# Requirements Document: ChronoImage (web portal)

## Introduction

ChronoImage is a static web portal that runs a real WebAssembly agent, snapshots its complete state at step boundaries, and lets a user recover from a crash, fork strategies and move the agent to a clean browser window. It is built for the Kiroween 2026 Resurrection category: Smalltalk-80's persistent image, applied to AI agents.

Out of scope: call-stack capture, Asyncify, threads, CRDTs, multi-agent coordination, persistent storage beyond the downloadable image, accounts and logins.

## Glossary

- **Guest**: the agent compiled from Rust to wasm32.
- **Runtime**: the Web Worker that owns the Engine, store, log and Guest instances.
- **Engine**: TypeScript code that chunks, hashes, stores, restores and exports memory.
- **Step**: one call to the Guest's `step`; each return is a **safepoint**.
- **Chunk**: fixed 4 KiB slice of linear memory.
- **Snapshot**: manifest of chunk references plus step index and effect-log cursor.
- **Effect**: an `llm` request returned by the Guest and fulfilled by the Runtime.
- **Effect log**: ordered record of effects (request hash, response, usage, latency, origin).
- **Image**: a self-contained `.chrono` file.

## Requirements

### Requirement 1: The agent

**User Story:** As a judge, I want to watch a real agent do real work.

#### Acceptance Criteria

1. THE Guest SHALL process a bundled public-domain text in 12 sequential steps, building an in-memory term graph and ranking terms with integer-only arithmetic.
2. WHEN a step completes its compute phase, THE Guest SHALL return an `llm` effect request asking for a one-sentence summary; WHEN the response is provided, THE Guest SHALL store it in memory and continue.
3. THE Guest SHALL expose a work-factor setting that scales per-step CPU cost, and THE UI SHALL display the setting and the measured per-step compute time.
4. THE Guest SHALL have no host imports and SHALL keep all state in a fixed-size linear memory (8 MiB, growth disabled).
5. THE Guest SHALL expose a readable state block (step, vocabulary size, top terms, summaries so far) so the UI can inspect it.

### Requirement 2: Snapshots

**User Story:** As a developer, I want the agent's whole state captured automatically at every step.

#### Acceptance Criteria

1. WHEN a step returns, THE Engine SHALL capture a snapshot automatically.
2. THE Engine SHALL split memory into 4 KiB chunks, hash each with SHA-256 and store identical chunks once.
3. THE Engine SHALL report per capture: capture time, dirty chunk count, new payload bytes and manifest bytes, all measured.
4. IF capture is requested while a step is executing, THEN THE Engine SHALL reject it with `NotAtSafepoint`.

### Requirement 3: Exact restore

**User Story:** As a developer, I want a restored agent to behave exactly like one that never stopped.

#### Acceptance Criteria

1. WHEN a snapshot is restored (into the live instance or a fresh one), THE Engine SHALL set memory and step index to the captured values and the effect-log cursor to the captured cursor.
2. WHEN the restored agent continues with the same effect responses, THE Guest SHALL produce the same outputs and the same final memory hash as an uninterrupted run.
3. WHEN restoring into a live instance, THE Engine SHALL write only chunks that differ from the current state.
4. IF restore fails, THEN THE Engine SHALL expose no partially restored state.

### Requirement 4: Crash and recovery race

**User Story:** As a judge, I want to break the agent and compare recoveries.

#### Acceptance Criteria

1. WHEN the user triggers "Crash at step N", THE Runtime SHALL discard the live Guest instance; the snapshot store and effect log SHALL remain (labeled as surviving storage).
2. THE UI SHALL offer three recoveries: cold restart (steps 0..N from scratch), journal replay (steps 0..N serving effects from the log) and ChronoImage restore (snapshot at step N).
3. WHEN a recovery finishes, THE UI SHALL show measured compute time, tokens that cold restart would re-spend and the state-hash check against the uninterrupted run.
4. THE UI SHALL label cold-restart token and LLM-wait figures as derived from recorded real usage and latency.
5. WHERE the user runs "Race all three", THE Runtime SHALL execute the three recoveries and present results side by side.

### Requirement 5: Fork

**User Story:** As a judge, I want to try two strategies from the same moment.

#### Acceptance Criteria

1. WHEN the user forks at snapshot S, THE Runtime SHALL create two branches that reference S without copying its chunks, each with its own config block value (strategy 0 or 1) written into Guest memory before resuming.
2. THE branches SHALL run concurrently (interleaved on effect waits) and SHALL NOT affect each other or S.
3. THE UI SHALL show both branches' outputs side by side and mark the fork point.
4. AFTER the fork point THE branches MAY diverge, including because LLM responses differ; THE UI SHALL state this.

### Requirement 6: Inspector and heatmap

**User Story:** As a technical judge, I want to see why snapshots are small and what the agent knows.

#### Acceptance Criteria

1. THE UI SHALL render a grid with one cell per chunk, highlighting chunks that changed in the latest step.
2. WHEN branches exist, THE UI SHALL distinguish chunks shared by both from chunks that diverged.
3. THE heatmap data SHALL come from Engine telemetry, not from a visual simulation.
4. THE UI SHALL show the Guest state block for any selected snapshot.

### Requirement 7: Portable image

**User Story:** As a judge, I want to download the agent and resume it in a clean window.

#### Acceptance Criteria

1. WHEN the user exports a snapshot, THE Engine SHALL produce one gzip-compressed `.chrono` file containing the manifest, every referenced non-zero chunk with its hash, the effect-log prefix, the module hash, the format version and step index.
2. WHEN a `.chrono` file is dropped on the page (including in a private window), THE Runtime SHALL verify it and resume the agent at the exported step, showing the measured restore time.
3. IF the module hash, version or any hash check fails, THEN THE Runtime SHALL show a typed error and change no state.
4. THE UI SHALL show the portable image size and the per-step delta size as separate numbers.

### Requirement 8: Effects, live and recorded

**User Story:** As a judge, I want it to work without the author's key, and I want to know what is real.

#### Acceptance Criteria

1. THE Runtime SHALL fulfil `llm` effects through `/api/llm`, a serverless proxy that holds the provider key.
2. THE proxy SHALL cap `max_tokens`, limit request size, honor a kill switch and return provider-reported `usage` unchanged.
3. THE Runtime SHALL start every session in Recorded mode and SHALL offer Live mode as an explicit toggle; IF the proxy is unavailable or limited while Live is on, THEN THE Runtime SHALL fall back to Recorded and the UI SHALL label the run Recorded.
4. THE fixtures SHALL contain real responses with capture date and model id for the default path and for both fork strategies.
5. WHILE replaying a log, THE Runtime SHALL verify each request hash and stop with `NonDeterminismDetected` on mismatch.
6. THE key SHALL never appear in the browser, snapshots, logs or images.
7. THE UI SHALL always show whether the current run is Live or Recorded.
8. THE app SHALL remain fully functional without live LLM access, because the Official Rules require the Project to be available free of charge and without restriction through the end of the Judging Period (January 29, 2027).

### Requirement 9: Benchmark page

**User Story:** As a skeptical reviewer, I want a reproducible comparison.

#### Acceptance Criteria

1. THE app SHALL include a Benchmark view that, for a configurable list of N and a configurable repetition count (default 10), measures time to recover the state at step N for the three strategies.
2. THE harness SHALL interleave strategies, discard warm-up runs, report n, p50, p95, min and max, and flag p95 as unreliable when n is below 20.
3. THE harness SHALL check each recovered state hash against the uninterrupted run and report failures instead of dropping them.
4. THE harness SHALL handle timer coarsening by batching sub-resolution operations and SHALL report the observed resolution.
5. THE app SHALL export raw results as JSON with browser version and core count.
6. THE project SHALL NOT assert numeric performance targets before they are measured.

### Requirement 10: Web portal and judge access

#### Acceptance Criteria

1. THE app SHALL be reachable at a public HTTPS URL with no login and no installation.
2. THE README SHALL name supported browsers (latest Chrome, Edge, Firefox) and explain that the in-memory store is lost on reload.
3. THE app SHALL work in a clean browser profile.
4. THE deployment SHALL remain stable and publicly accessible through the end of the Judging Period.

### Requirement 11: Repository and submission compliance

#### Acceptance Criteria

1. THE repository SHALL be public on GitHub with an MIT LICENSE visible in the About section.
2. THE repository SHALL contain `.kiro/` at the root, not matched by any `.gitignore` rule, with specs, steering, hooks and a `docs/kiro-usage.md` log.
3. THE repository SHALL contain all source, assets and setup instructions, and the README SHALL list third-party dependencies and the corpus attribution.
4. ALL authored work SHALL be created between Oct 30 and Dec 4, 2026; THE README SHALL state that no pre-existing project code was used and SHALL disclose any other pre-existing resource (libraries, the corpus text, fonts).
5. THE demo video SHALL contain no copyrighted music or third-party trademarks.
6. ALL submission materials (video narration or English subtitles, description, testing instructions, README, Kiro write-up) SHALL be in English.

### Requirement 12: Correctness tests

#### Acceptance Criteria

1. THE test suite SHALL include property-based tests (fast-check, real `agent.wasm`) for restore equivalence, fork isolation and image round-trip with tamper detection.
