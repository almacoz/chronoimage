# How ChronoImage was built with Kiro

Every line comes from [kiro-usage.md](kiro-usage.md), which has the dates, numbers and mistakes.

**Surfaces.** Kiro IDE for the whole build. No MCP server was enabled or used.

**Specs.** Four specs in `.kiro/specs/` (the app, persistence and the portable module, the narrative pass, the memory-cell card), followed task by task. In the closing review every fix had a test that failed first.

**Steering.** `product`, `tech` and `determinism-and-honesty` made the biggest difference: integer-only arithmetic in the agent, and no hardcoded or estimated number anywhere. Every figure on the page is measured, read from the provider, or labeled as derived from recorded values.

**Hooks.** Hook A runs the engine tests when files under `guest/`, `web/src/engine/` or `web/src/runtime/` are saved. Hook B lists added lines that look like a hardcoded metric. They report and never block. A deliberate mutation (chunk size 4096 to 2048) passed the first version of Hook A; adding two test files made it fail. Hook A caught one real break, a test whose meaning changed when image format 2 became valid, and had one failure we could not explain. Hook B has not yet caught a real violation. Neither sees files written from the shell.

**Property-based tests.** fast-check properties run against the real `agent.wasm`: restore equivalence, fork isolation, image round trip with tamper detection, and replay divergence. The tamper property found a hole no unit test aimed at: the unused bits of the last deflate byte were accepted. The file now carries a SHA-256 of its compressed stream.

**Measuring before deciding.** Gate 1 measured a full 8 MiB capture at a median 41.07 ms while only 203 to 205 of 2,048 chunks change per step, so capture is incremental. Gate 2, and reading the code against its numbers, exposed three guest defects (one a quadratic duplicate-edge check) before the agent was frozen. Autosave's assumption of a free overlap held in Node and was wrong in Chrome; the decision rule was written before measuring. Kiro's Chrome measurement showed the first fix of a 1.7 s pause at step 7 was incomplete; after the second, the click took 48 to 105 ms.

**Real browser checks.** `check:ui` drives headless Chrome over the DevTools protocol against a production build. It caught what Node tests could not: Pause did nothing because the Worker handled it only after all 13 steps, and a wrong consent notice for a module from a file. On the final code it ran 51 of 51 in both themes, with 443 unit tests passing, with the author's own browser open.

**What went wrong.** A null-pointer write cost about 90 minutes. A fixed-capacity edge table silently dropped edges at step 7. A mutant we thought a test covered survived. A change of ours turned every editor refusal into "That cannot be done right now." A number format we chose was reversed because one screen showed two. Some guards cannot be tested, and the log says which.

**Closing review.** A reviewer's findings became 12 commits, one per item.

## Other tools

Claude (Anthropic) was used as an external reviewer. It audited Kiro's work and reports; found
two autosave defects in Phase A (Clear saved state could restore the record; the save wait had no
cap) and the Inspector not refreshing after a live edit; fixed the step 7 pause that Kiro had
found and measured (Kiro's Chrome measurement proved the first fix incomplete); suggested the
text changes of N1-N6; and wrote parts of the README. Specs, steering, hooks, the agent, the
runtime and most of the UI and tests were built with Kiro.
