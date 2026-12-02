# ChronoImage

**Persistent memory snapshots for WebAssembly AI agents**

ChronoImage brings Smalltalk-80's persistent image concept to AI agents: capture complete agent state at every step boundary, restore after a crash, fork strategies from a single moment, and move a running agent to a different browser window.

Built for the Kiroween 2026 Hackathon (Resurrection category).

---

## What it does

- **Runs a real AI agent** (Rust/WASM, 8 MiB memory, processes Frankenstein in 12 steps)
- **Snapshots automatically** at every step boundary using 4 KiB chunks with SHA-256 deduplication
- **Recovers from crashes** three ways: cold restart, journal replay, or ChronoImage instant restore
- **Forks strategies** from any snapshot without copying memory
- **Exports portable images** as `.chrono` files that resume in a clean browser window

---

## Run locally

```bash
npm install
npm run dev
```

Open http://localhost:5173 in Chrome, Edge, or Firefox (latest). The app needs a secure context (https or localhost) for Web Crypto.

Live mode is optional. To use it locally, copy `.env.example` to `.env.local` at the repository root (it is gitignored) and set `LLM_API_KEY` and `LLM_MODEL`; `npm run dev` serves `/api/llm` from the same handler that runs on Vercel.

**Note:** The in-memory snapshot store is lost on page reload. Use the Download button to save a `.chrono` image before closing.

---

## Test

```bash
npm test
```

Property-based tests (fast-check + Vitest) verify restore equivalence, fork isolation, and image integrity against the real `agent.wasm`.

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
- In-memory store (download `.chrono` to persist)
- 8 MiB fixed memory, no growth
- One effect kind (`llm`)

---

## No prior code

All code, design, and assets were created between Oct 30 and Dec 4, 2026 for this hackathon. No pre-existing project code was reused. Third-party libraries and the public-domain corpus text are listed above.

---

## License

MIT License - see LICENSE file

---

## Attribution

Corpus: "Frankenstein; or, The Modern Prometheus" by Mary Shelley (1831 edition). Public domain. Digital edition by Standard Ebooks (https://standardebooks.org/ebooks/mary-shelley/frankenstein).
