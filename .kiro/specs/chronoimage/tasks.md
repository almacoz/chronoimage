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

- [ ] 5. Gate 1: measure capture time on 8 MiB, record the decision in design.md; decide Rust versus AssemblyScript fallback

## Milestone 2: Product (end of Wed Dec 2)

- [ ] 6. Runtime Worker and effect executors
  - Log, replay with hash verification, Live executor, Recorded executor, `LiveRequired`
  - _Requirements: 8.1, 8.3, 8.5, 8.7_

- [ ] 7. LLM proxy `api/llm.ts`
  - Key from env, `max_tokens` cap, size limit, kill switch, returns `usage`
  - Set the provider-side monthly spend limit
  - _Requirements: 8.1, 8.2, 8.6_

- [ ] 8. Record fixtures through the Live path
  - Base 12-step run, plus strategy-0 and strategy-1 suffixes from the default fork point; store model id and date
  - _Requirements: 8.4_

- [ ] 9. UI: header (mode, work factor), timeline, Run/Pause/Step, state inspector
  - _Requirements: 1.3, 6.4_

- [ ] 10. Crash at N and the three-way recovery race
  - Cold, replay, restore, state-hash check, derived tokens and LLM wait labeled
  - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5_

- [ ] 11. Fork into two branches with side-by-side outputs
  - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [ ] 12. Heatmap (changed chunks, shared versus diverged)
  - _Requirements: 6.1, 6.2, 6.3_

- [ ] 13. Deploy preview to Vercel; verify in a clean browser profile
  - _Requirements: 10.1, 10.3_

- [ ] 14. Gate 2: measure per-step compute; adjust work factor honestly

## Milestone 3: Polish, proof, video (Thu Dec 3)

- [ ] 15. `.chrono` export, drag-drop import, tamper checks
  - [ ]* 15.1 Property 3: Image round trip and tamper detection
    - **Validates: Requirements 7.1, 7.2, 7.3**
  - _Requirements: 7.1, 7.2, 7.3, 7.4_

- [ ] 16. Benchmark view and JSON export
  - Interleaving, warm-up, batching, p50/p95/min/max/n, hash check, timer resolution
  - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6_

- [ ]* 17. Property 4: Replay divergence is detected
  - **Validates: Requirements 8.5**

- [ ] 18. Design pass: dark theme, spacing, empty and error states, limits note, Live/Recorded badge
  - _Requirements: 8.7, 10.2_

- [ ] 19. Guided demo path that performs the real operations in order (for the video)

- [ ] 20. README: what and why, run and test instructions, limits, dependencies, corpus attribution, no-prior-code statement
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
