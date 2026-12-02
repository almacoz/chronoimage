# Implementation Plan: ChronoImage

Hard dates (Colombia time): deadline Fri Dec 4, 5:00 PM (2:00 PM PT). Target submitting by Dec 4 noon at the latest. Upload the video early; it can take hours.

## Milestone 1: Core (end of Tue Dec 1)

- [ ] 0. Confirm Kiro credits: the request deadline was Tue Dec 1, 12:00 PM PT (3:00 PM Colombia) and review can take 48 business hours; credits must be redeemed by Dec 4. If you do not have them, build on your existing Kiro plan and trim scope

- [x] 1. Scaffold and compliance
  - Public GitHub repo, MIT LICENSE, README skeleton, `.kiro/` committed and not ignored
  - Vite + React + TS + Tailwind in `web/`, Vitest + fast-check, Comlink
  - Write `docs/kiro-usage.md` skeleton (specs, steering, hooks, MCP, PBT, agents, surprises) and keep adding to it
  - _Requirements: 11.1, 11.2, 11.4_

- [x] 2. Guest agent (Rust no_std)
  - Corpus (12 segments, public domain, headers stripped), term table, propagation, effect protocol, config block, state block
  - Build flags: fixed 8 MiB, no growth, no imports; `npm run build:guest` writes `web/public/agent.wasm`
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

- [x] 3. Engine core
  - [x] 3.1 Chunker, SHA-256, ChunkStore with dedup and zero chunk
  - [x] 3.2 capture with telemetry (time, dirty chunks, payload bytes, manifest bytes)
  - [x] 3.3 restore (live diff-write and fresh-instance full write), failure discards instance
  - [x] 3.4 fork and snapshot graph
  - _Requirements: 2.1, 2.2, 2.3, 2.4, 3.1, 3.3, 3.4, 5.1_

- [x] 4. Property tests 1 and 2 against the real wasm
  - [x]* 4.1 Property 1: Restore equivalence
    - **Validates: Requirements 2.1, 3.1, 3.2**
  - [x]* 4.2 Property 2: Fork isolation
    - **Validates: Requirements 5.1, 5.2**

- [x] 5. Gate 1: measure capture time on 8 MiB, record the decision in design.md; decide Rust versus AssemblyScript fallback

## Milestone 2: Product (end of Wed Dec 2)

- [x] 6. Runtime Worker and effect executors
  - Log, replay with hash verification, Live executor, Recorded executor, `LiveRequired`
  - _Requirements: 8.1, 8.3, 8.5, 8.7_

- [ ] 7. LLM proxy `api/llm.ts`
  - [x] 7.1 One OpenAI-compatible chat-completions client (OpenRouter by default): `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` (no default), `LLM_DISABLED`; `max_tokens` 128, 2 KiB request cap; `reasoning: { enabled: false }` in one constant; usage normalized or null; provider, finish reason, cost and reasoning tokens stored as reported or null; empty, missing or truncated (`finish_reason: "length"`) completions are typed errors; provider-reported model id; tests against a mock provider only; local runs read the repo-root `.env.local`
  - [ ] 7.2 Account actions (author): OpenRouter key with a per-key credit limit; `.env.local` with `LLM_API_KEY` and `LLM_MODEL=qwen/qwen3.8-flash` (done); one manual real call through the local proxy (author); privacy setting (no training on prompts); the same variables in Vercel at deploy time (Task 13)
  - _Requirements: 8.1, 8.2, 8.6_

- [x] 14. Gate 2: measure per-step compute; adjust work factor honestly
  - **Moved before Task 8 (Dec 1).** Fixture keys contain the request hash, which is the hash of the prompt, which the guest computes from state that depends on the guest build and on `work_factor`.
  - Measure per-step compute (in the browser as well as Node) and choose the default `work_factor` so that a step costs a visible amount of time
  - Then **freeze** the guest module and the default `work_factor`: record the module SHA-256 and the value in design.md. Any later guest change invalidates the fixtures.
  - Done Dec 2: three guest defects found and fixed first; default `work_factor` 500 (approved); fresh restore re-measured in Chrome; module `8bc4dab7…7be7` frozen, tag `guest-frozen`.

- [x] 8. Record fixtures through the Live path
  - Only after Gate 2 (Task 14) has frozen the guest (tag `guest-frozen`) and the default `work_factor`; record the module hash and work factor with the fixtures
  - Validate every response before writing anything: non-empty content, `finishReason === "stop"`, `reasoningTokens` 0 or null. Abort the whole recording with a clear error on the first failure; never record a bad response and never write a partial fixture file
  - Base 12-step run, plus strategy-0 and strategy-1 suffixes from the default fork point; store model id and date
  - Done Dec 2: 18 entries (12 base + 6 strategy-1); the strategy-0 branch reuses the base answers (same questions). Offline test covers base, crash/restore at every step, cold restart, journal replay and both branches
  - _Requirements: 8.4_

- [x] 9. UI: header (mode, work factor), timeline, Run/Pause/Step, state inspector
  - In Recorded mode, choosing a work factor other than the frozen default shows a clear "needs Live" message (no recording matches it)
  - Usage the provider did not report is shown as "n/a"
  - _Requirements: 1.3, 6.4_

- [x] 10. Crash at N and the three-way recovery race
  - Cold, replay, restore, state-hash check, derived tokens and LLM wait labeled
  - Repetitions (default 5, strategies interleaved), median and min–max shown (replaces the cancelled Task 16)
  - Per-step delta shown as measured: dirty chunk count and bytes; never described as "kilobyte-scale"
  - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5_

- [x] 11. Fork into two branches with side-by-side outputs
  - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [x] 12. Heatmap (changed chunks, shared versus diverged)
  - _Requirements: 6.1, 6.2, 6.3_

- [ ] 13. Deploy preview to Vercel; verify in a clean browser profile
  - Ready (Dec 2): root `package.json` (`type: module`), `vercel.json`, `DEPLOY.md` with exact steps and variables; build verified from a clean checkout. Remaining: author creates the project, sets the variables, deploys, runs the checks in DEPLOY.md §4
  - _Requirements: 10.1, 10.3_

<!-- Task 14 (Gate 2) moved above Task 8 on Dec 1; see there. -->

## Milestone 3: Polish, proof, video (Thu Dec 3)

- [x] 15. `.chrono` export, drag-drop import, tamper checks
  - [x]* 15.1 Property 3: Image round trip and tamper detection
    - **Validates: Requirements 7.1, 7.2, 7.3**
  - _Requirements: 7.1, 7.2, 7.3, 7.4_

- [-] 16. ~~Benchmark view and JSON export~~ **Cancelled (author scope cut, Dec 2).** Replaced by repetitions in the recovery race (Task 10): default 5 runs per strategy, median and range shown, cold-restart LLM wait and tokens labeled as derived from recorded values. Requirement 9 (benchmark page) is not met by design; the README says so.
  - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6 (not delivered)_

- [x]* 17. Property 4: Replay divergence is detected
  - **Validates: Requirements 8.5**

- [x] 18. Design pass: dark theme, spacing, empty and error states, limits note, Live/Recorded badge
  - Dec 2 (author brief): Smalltalk-80 vocabulary (Inspector, Transcript, Image, notifier on crash), Smalltalk-80 credit in the footer; story column (Run, Crash and recover, Fork) beside Inspector / Memory / Image / Transcript; inspector defaults to step 6; changed cells flash; fork shows both top-10 lists, answers and measured shared/diverged chunks; last step labelled final answer; branch B strategy editable in the Inspector, marked modified
  - _Requirements: 8.7, 10.2_

- [x] 19. Guided demo path that performs the real operations in order (for the video)

- [x] 20. README: what and why, run and test instructions, limits, dependencies, corpus attribution, no-prior-code statement
  - _Requirements: 10.2, 11.3, 11.4_

- [ ] 21. Record the video (under 3 minutes, English narration or English subtitles, no music or trademarks), upload to YouTube as unlisted, check it plays, then make it public
  - _Requirements: 11.5_

## Milestone 4: Submit (Fri Dec 4 morning)

- [ ] 22. Freeze: no more edits to repo, app, video or linked material after submitting
- [ ] 23. Kiro hooks, created in the Kiro Hooks UI and committed
  - Hook A: on save of `guest/**` or `web/src/engine/**`, run the engine test suite and report failures
  - Hook B: on save of `web/src/ui/**`, check that no metric value is hardcoded (all numbers come from telemetry), and report violations
- [ ] 24. Optional MCP: browser automation (for the agent to verify the UI) and a docs server for library lookups; log what each enabled in `docs/kiro-usage.md`
- [ ] 25. Devpost form: category Resurrection, working URL, Kiro write-up (from `docs/kiro-usage.md`), bonus entries
  - Social Blitz: a post starting with `#KiroweenHackathon26` about what Kiro changed for you, written by you in your own words (the Kiro team judges originality), published before the deadline
  - Blog: a public post, published before the deadline, stating it is written as part of the Kiroween 2026 hackathon
- [ ] 26. Final checklist run (repo public, license visible, `.kiro` not ignored, URL works in a clean profile, video public, teammates accepted if any)
