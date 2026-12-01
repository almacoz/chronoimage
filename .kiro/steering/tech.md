---
inclusion: always
---
# Tech stack and conventions

## Stack
- **Guest agent:** Rust, `#![no_std]`, target `wasm32-unknown-unknown`, built to `web/public/agent.wasm` (committed so deploys need no Rust toolchain).
- **Web app:** Vite + React + TypeScript (strict) + Tailwind.
- **Runtime:** one dedicated Web Worker (`web/src/runtime/`) owns the Engine, the chunk store, effect log and all Guest instances; the UI talks to it through Comlink.
- **Hashing:** `@noble/hashes` SHA-256 (synchronous).
- **Compression:** native `CompressionStream('gzip')` for `.chrono` files.
- **Tests:** Vitest + fast-check (property-based) running against the real `agent.wasm` in Node.
- **Hosting:** Vercel: static site plus one serverless function `api/llm.ts` (key custody). Cloudflare Pages Functions is an acceptable alternative.

## Repository layout
```
/.kiro/            specs, steering, hooks (must be committed)
/guest/            Rust crate for the agent
/web/              Vite app: src/engine, src/runtime, src/ui, src/bench
/api/llm.ts        LLM proxy
/fixtures/         recorded real LLM runs (JSON) + corpus
/docs/             kiro-usage.md, measurements.json (written by the bench, never by hand)
LICENSE (MIT)  README.md
```

## Conventions
- TypeScript strict, no `any` in the engine.
- Engine code is pure and framework-free (no React, no DOM) so it runs in Node tests.
- Small modules, explicit typed errors (`NotAtSafepoint`, `ModuleMismatch`, `IntegrityError`, `NonDeterminismDetected`, `LiveRequired`).
- Commit early and often with meaningful messages: the history is part of the Kiro write-up.
- Never commit secrets. The API key lives only in Vercel environment variables.

## Commands (keep these working)
- `npm run build:guest` builds `agent.wasm`
- `npm run dev`, `npm run build`, `npm test`
