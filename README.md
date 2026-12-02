# ChronoImage

**Persistent memory snapshots for WebAssembly AI agents**

ChronoImage brings Smalltalk-80's persistent image concept to AI agents: capture complete agent state at every step boundary, restore after a crash, fork strategies from a single moment, and move a running agent to a different browser window.

Built for the Kiroween 2026 Hackathon (Resurrection category).

---

## What it does

- **Runs a real agent** (Rust compiled to WebAssembly, fixed 8 MiB memory) that reads *Frankenstein* in 12 segments into one cumulative term graph and, after each segment, asks an LLM for a one-sentence theme from the agent's current top 10 terms (ranked over everything read so far, with integer arithmetic)
- **Snapshots its whole memory after every step**: 2,048 chunks of 4 KiB, SHA-256, deduplicated; only chunks whose bytes changed are hashed again
- **Crash and recover**: discard the live instance at any step and race cold restart, journal replay and restore, with repetitions, median and range, and a state-hash check against the uninterrupted run
- **Fork**: two strategies from the same snapshot, side by side, without copying chunks
- **Memory heatmap**: one cell per chunk, changed chunks per step, shared versus diverged chunks between branches
- **Portable `.chrono` images**: planned (Task 15), not built yet

### Measured, not claimed

Numbers come from the app itself or from the gates recorded in `.kiro/specs/chronoimage/design.md` (headless Chrome 158, production build, 10-core laptop). At the default work factor (500):

- Per-step snapshot delta: 267–268 of 2,048 chunks change per step, about 1.04–1.05 MiB of chunk data. The UI shows the exact count and bytes for every step. Snapshots are not small; they are cheap to take (incremental capture p50 4.4 ms) and to restore (fresh instance + full write p50 2.35 ms).
- Guest compute per step: p50 44.0 ms; 12 steps: p50 479.0 ms.
- Recovering step 9 in the UI's race (one example run, n = 5 each): cold restart and journal replay about 325–330 ms each, restore about 2.5 ms. A real cold restart would also wait for 8 LLM calls; the UI shows that wait, the tokens and the cost as derived from the recorded values (11.14 s, 485 input and 203 output tokens).

---

## Run locally

```bash
cd web
npm install
npm run dev
```

Open http://localhost:5173 in Chrome, Edge, or Firefox (latest). The app needs a secure context (https or localhost) for Web Crypto.

Live mode is optional. To use it locally, copy `.env.example` to `.env.local` at the repository root (it is gitignored) and set `LLM_API_KEY` and `LLM_MODEL`; `npm run dev` serves `/api/llm` from the same handler that runs on Vercel.

**Note:** The snapshot store and the effect log live in the tab's memory and are lost on page reload.

---

## Test

```bash
cd web
npm test              # unit + property tests against the real agent.wasm, offline demo path
npm run smoke:guest   # guest ABI, counters per step, strategies, determinism
npm run check:ui      # production build in headless Chrome: run, pause, crash, race, fork, heatmap (needs Chrome)
npm run gate1         # capture-cost measurement (Node)
npm run gate2         # per-step compute vs work factor (Node); gate2:browser for Chrome
```

Property-based tests (fast-check + Vitest) check restore equivalence, fork isolation and incremental-versus-full capture against the real `agent.wasm`. No automated test calls a real LLM.

### Recorded and Live

The app starts in **Recorded** mode: 18 real answers captured once from the live provider (`qwen/qwen3.8-flash` via OpenRouter, Dec 2, 2026), stored with model, provider, usage, cost, latency and date in `web/public/fixtures/recorded.json`. They cover the default path fully offline: the base run, a crash at any step, and the fork at step 6 into both strategies. They are valid only for the frozen agent module (git tag `guest-frozen`) and work factor 500; other choices may need Live, and the UI says so. `npm run record:fixtures` re-records them through the local proxy (real calls, uses `.env.local`).

---

## Build

```bash
npm run build        # web app
npm run build:guest  # Rust agent → web/public/agent.wasm
```

The committed `agent.wasm` is used for deployments (no Rust toolchain required). Rebuilding the guest produces a new module hash; older `.chrono` images will be rejected with `ModuleMismatch`.

---

## Supported browsers

- Chrome (latest)
- Edge (latest)
- Firefox (latest)

Requires WebAssembly, Web Workers, CompressionStream, and performance.now.

---

## Dependencies

- **Rust agent:** `#![no_std]`, integer-only arithmetic, no host imports
- **Web:** Vite, React, TypeScript, Tailwind CSS, Comlink; SHA-256 via the browser's Web Crypto API
- **LLM (optional, Live mode only):** any OpenAI-compatible chat-completions provider through `api/llm.ts`; the deployment uses OpenRouter. The app works without it in Recorded mode.
- **Tests:** Vitest, fast-check, @noble/hashes (reference SHA-256 in the capture-cost gate only)
- **Corpus:** "Frankenstein; or, The Modern Prometheus" by Mary Shelley (1831 edition). Public domain. Digital edition by Standard Ebooks

---

## Limits

- Snapshots only at step boundaries (no mid-step capture)
- Restore only into the same module (hash must match)
- In-memory store, lost on reload (`.chrono` export is planned, not built yet)
- 8 MiB fixed memory, no growth
- One effect kind (`llm`)
- Recorded answers exist only for the default work factor and the fork at step 6
- No benchmark page: the planned benchmark sweep (Requirement 9) was cut; the recovery race reports median and range over repetitions instead

---

## No prior code

All code, design, and assets were created between Oct 30 and Dec 4, 2026 for this hackathon. No pre-existing project code was reused. Third-party libraries and the public-domain corpus text are listed above.

---

## License

MIT License - see LICENSE file

---

## Attribution

Corpus: "Frankenstein; or, The Modern Prometheus" by Mary Shelley (1831 edition). Public domain. Digital edition by Standard Ebooks (https://standardebooks.org/ebooks/mary-shelley/frankenstein).
