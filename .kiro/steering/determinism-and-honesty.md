---
inclusion: always
---
# Determinism and honesty rules

## Guest (Rust)
- Integer-only arithmetic (fixed point). No floating point in state-affecting code.
- No `HashMap`/`HashSet` with random hashers; use fixed-capacity open addressing with a fixed hash function or ordered structures.
- No imports from the host. No clock, no randomness, no I/O. The only outside interaction is returning an effect request.
- All mutable state lives in linear memory. Memory size is fixed (initial = max); `memory.grow` is not used.
- Every return from `step` is a safepoint: the shadow stack is empty and nothing is held outside linear memory.

## Engine and runtime
- Snapshots are taken only at safepoints.
- Replay verifies the request hash of every consumed effect and stops with `NonDeterminismDetected` on mismatch. Never serve a mismatched response.
- Forks diverge after the fork point; do not claim LLM determinism beyond the replayed prefix.

## Metrics
- No hardcoded, placeholder or estimated metric values anywhere in code, docs or UI.
- Every displayed number comes from telemetry (`performance.now()`), from provider-reported `usage`, or is derived from recorded real values and labeled "derived from recorded values".
- Label every run **Live** or **Recorded**. Recorded fixtures are real responses with capture date and model id; never synthetic.
- Show delta bytes and portable image bytes as separate numbers.
- State the limits in the UI: snapshots at step boundaries only, restore only into the same module, and on a page reload only the main branch's latest step survives (autosaved in this browser, resumed only when the user asks); earlier snapshots, forks, the Transcript and race results are lost (use the `.chrono` download for more).
- Autosave never changes a run by itself: it is saved after a quiet period, never resumed without the user pressing Resume, paused while a saved run is waiting for a decision, and a failure to save is shown, never thrown into a step.
- Do not assert performance targets before measuring. Report results as measured, including unfavorable ones.

## Security
- The LLM key never reaches the browser, a snapshot, a log or an exported image.
- The proxy enforces small `max_tokens`, a request size cap and a kill switch; the provider-side spend limit is the real cap.
