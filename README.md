# ChronoImage

**Inspect, rewind and hand over an AI agent's whole memory: Smalltalk-80's image, rescued for auditing AI agents.**

Smalltalk-80 kept an entire running system in one image file that you could save, carry to another machine, resume and inspect. ChronoImage rescues that idea for an AI agent: a small Rust agent compiled to WebAssembly runs in the browser, and after every step its complete 8 MiB memory is captured. When it crashes you restore it instead of starting over; when you want to try another strategy you fork it; when you want to move it you save a `.chrono` file and drop it into a clean window, where it resumes. The AI model itself is never touched: what is captured is the memory of the program that uses it. It has limits, listed below, but it works end to end.

The use we find most promising is one we did not set out to build: **auditing**. As agents multiply and run unattended, someone, or a little ironically another agent, will have to find out when and why one of them went wrong. A trace shows what an agent said; an image shows what it had in memory when it said it, and lets you go back to that moment and try something else.

Built for the Kiroween 2026 Hackathon (Resurrection category). Deployment instructions: [DEPLOY.md](DEPLOY.md).

---

## Why bring this back now

Smalltalk-80 kept a whole running system in one image file: stop it, copy it, move it, resume it exactly where it was. Most of today's tooling went the other way, source files that are compiled and run, where a stopped program loses its state. That was a good trade for most software, but it left a gap for the programs we are now writing the most: **long-running AI agents**. They take many steps, call a paid and non-deterministic model along the way, and when they crash the usual answer is to start over and pay for every step again.

ChronoImage is a small, working answer to that gap, and it is built from things that were not available to Smalltalk's images:

- **A sandbox.** The agent is a WebAssembly module with fixed memory and no host imports, so its image is just its memory: portable across windows and machines, and isolated from the host. Smalltalk images were tied to one VM and carried arbitrary code with them.
- **Content-addressed chunks.** Memory is split into 4 KiB chunks identified by SHA-256, so every restore is checked chunk by chunk, snapshots share what did not change, and a failed restore leaves nothing half-written.
- **An effect log for the model.** The one non-deterministic thing the agent does, asking an LLM, is recorded and replayed after a hash check, so a restored agent does not ask (or pay) again and a replay that diverges is detected, not silently accepted.
- **A single portable file.** A `.chrono` image is verified end to end before it changes anything, carries the agent module it was taken with, and resumes in a clean window.

### Where this could be useful

These are the uses the demo points at, shown here on one small agent. They are not yet proven on a production agent.

- **Recovering a crashed agent without re-spending.** The page measures it: restoring step 9 takes about 2.4 ms, and a real cold restart would also re-spend 11.14 s of LLM wait and 688 tokens (derived from recorded values).
- **Skipping the work that built the state.** Restoring costs the same however much computation produced the memory. Measured in the app at work factor 1000, recovering step 12: restore 2.80 ms, journal replay 1.01 s, cold restart 1.07 s, all 5/5 state hashes matching (at work factor 500, step 9: 2.5 ms against about 0.37 s). Replay grows with the steps and the work; restore does not. This matters most for agents whose state is a large derived structure, such as an index, a graph or a parsed codebase, that is slow to rebuild.
- **Trying another strategy from the middle of a run.** Fork at step 6, change one setting, and compare the two branches; the branches share 2,044 of 2,048 chunks, and no step before the fork is recomputed.
- **Handing a run to someone else.** Attach a `.chrono` file to a bug report or a review and the other person resumes the agent at that step, with the same state hash.
- **Inspecting and correcting a live agent.** The Inspector reads any snapshot and can write into the running agent's memory, as Smalltalk's Inspector did, with no restart.
- **Auditing an agent after something went wrong.** An auditor, human or agent, can step through the stored snapshots and read the agent's state at each one, fork from the step in question to test a counterfactual ("what would it have done without this value?") and compare the branches, and receive the run as a `.chrono` file that resumes with the same state hash. The operations an auditor needs (read a snapshot, compare two, fork and measure, and search a word across every snapshot) already exist on the page; exposing them as tools another agent can call is a natural next step.

### What is not new

The ingredients have precedent, and we do not claim otherwise. Saving a whole running system in an image is Smalltalk's. Recording a program's external effects and replaying them after a crash is the idea behind durable-execution systems, and snapshot and restore of whole machines or processes is long established in virtual machines and in tools such as CRIU and Firecracker. Checkpoint-based time travel and record-and-replay for AI agents also exist already: LangGraph saves a checkpoint of its declared state at every super-step and can replay or fork from one, Temporal rebuilds a workflow by replaying its event history, and open-source tools such as Rewind and Agent VCR record agent runs so a failure can be forked and replayed. Those capture calls, traces or the state a developer declared, and re-run code after the restore point. What this project adds is the combination, for an AI agent, in a form anyone can open in a browser: a verified, portable image of the agent's whole memory plus its effect log, restored without re-executing anything, with fork and live inspection on top.

### What would make it practical

The limits below are also the next steps: images that survive changes to the agent's code (today a snapshot restores only into the module that took it; an image carries that module and a module from a file runs only after you confirm it, see Limits), images with authenticity and not only integrity (today they carry SHA-256 digests, not a signature), more effect kinds than one LLM call, and snapshots inside a step. Each is listed under Limits.

Auditing real agents this way needs four more things, and we want to be plain about them:

- **Agents built for it.** This works because the agent's memory is closed (a WebAssembly module with no host imports), everything external passes through the effect log, and snapshots are taken between steps. Most agents today are Python processes that reach the network and the file system freely; their state cannot be captured the same way.
- **A published map of the memory.** Bytes are only useful if you know what they mean. The Inspector understands the agent's term table because the agent is frozen, its layout was found by reading a real snapshot, and the page checks that layout at startup. To audit arbitrary agents, each would have to publish a map of its memory, much as programs ship debug symbols.
- **Signatures.** An image shows it was not damaged, not who made it. For a third party to trust it, it would have to be signed.
- **Privacy.** An image contains everything the agent held, including user data and any secret in its memory. An auditor sees all of it, so access control and masking would be needed.

Correcting an agent has a similar limit: an edit is safe only when it respects the agent's own structures. Renaming a term or changing its score is; deleting one is not, because the agent's connections refer to the term's row, and lowering its score does not last because the agent recomputes it. Making an agent forget something needs the agent's cooperation.

---

## What you can do on the page

1. **Run.** The agent reads *Frankenstein* in 12 segments into one cumulative term graph. After each segment it asks an LLM for a one-sentence theme from its current top 10 terms, ranked with integer arithmetic over everything read so far. A snapshot is taken after every step; the timeline shows each step's compute time and how many chunks changed.
2. **Crash and recover.** Discard the live instance at any step. A notifier lists what survived (chunk store, snapshots, effect log). Race three recoveries, 5 repetitions each by default, with median, range and a state-hash check against the uninterrupted run: cold restart, journal replay, and ChronoImage restore.
3. **Edit and fork.** Choose the fork step (default 6) and edit branch B's config block: strategy 0 or 1, work factor 100, 250, 500 or 1000. Branch A is the unedited control. After both branches run, an *Effect of your edit* panel shows, all computed from the two branches' snapshots: whether A's final memory hash equals the main run's (the control check), the edit itself, in how many remaining steps the top 10 lists differ and which terms entered or left, the first answer that differs, how many chunks differ at the end, and the measured compute of each branch. An edit to the same values reports "no effect" with zero counts. In Recorded mode, only the edits that can run on the recorded answers are enabled; the page finds out by running each one offline.
4. **Inspect and edit live.** As in Smalltalk-80, the Inspector can change the running agent: at a branch's latest step, write a new name or score into one of its terms, also while the run is going. The write happens at the next safepoint, between steps; the current snapshot is re-captured, so a saved image carries the edit, and the agent simply continues from the edited memory, with no restart and no rebuild. The Transcript logs each edit. In Recorded mode, the first question the edited memory asks has no recorded answer, so the run stops there until Live is on; the Fork panel's effect panel then compares the branches up to that step. The Inspector reads the agent's state block and config block from any snapshot. The memory heatmap shows all 2,048 chunks, the ones that changed in the selected step, and shared versus diverged chunks between branches. The Transcript logs every step, crash, race, fork and image, as measured. These panels, and the Image panel, start collapsed; the guided demo opens what it needs.
5. **Move it.** Save any snapshot as a `.chrono` image, open a private window, drop the file: the agent resumes at that step and the page shows the measured restore time.

A **Guided demo** strip at the top performs these operations in order; every button runs the real operation, then scrolls to the panel where the result appears and outlines it briefly. A slim bar with the same steps stays at the top of the screen, so the next action is always in reach. *Edit and fork* takes two clicks, Fork and then Run both, so the forked branches can be seen ready at the fork step before they run; *Move it* is manual and says so. A "?" next to each term (snapshot, chunk, fork, config block, work factor, Recorded versus Live, and others) opens a one-line explanation; it works with the keyboard and screen readers. The header has an ENG/ESP control (English by default) that translates the interface; the agent's terms, its questions, the LLM's answers, hashes and numbers stay as they are. For the same reason the page is marked `translate="no"`, so browsers do not machine-translate them.

**Simple view and the whole page.** A first visit starts in a simple view: the header, "How it works", the demo bar with the narrator, the current demo step in large type and only the panel or panels that step uses; the other panels stay in the page, hidden. The narrator ("What just happened") says in two plain sentences what the last action did, with the figure that action measured, and "Look at it here →" shows and frames the panel concerned even if the current step does not use it. The button "View the whole page" shows everything described above; the choice is kept in this browser (`?view=full` or `?view=simple` in the address overrides it for that load). A run that comes from an image or from the autosave gets a demo of four steps instead of seven, because an image does not carry the steps before its own. Errors are written as a sentence of what happened and what to do, with the technical name folded into a detail.

**The cells of the memory map.** Hover a cell, or move to it with the arrow keys, Home and End, and a card shows what that 4 KiB chunk holds: how many bytes are not zero, 32 bytes in hexadecimal around the first readable text (or around the first byte that changed in that step), the readable text with its positions, and what lives there when it is known: the term table (with the rows that fall in that chunk), the agent's state block, its config block, or its input/output buffer, in which case the card shows the whole question the agent wrote at that step. Where nothing is known it says "No known structure". The positions come from the module's own exports and the term table's layout, and the term table is named only for a module whose layout the page confirmed.

**Does it end as if it had never crashed?** After a crash, a restore and the run to its end, the page runs the whole job again in the background (offline, from the start, giving way to your clicks) and compares the SHA-256 of the final memory with the main run's; the narrator reports the result as it is, the same fingerprint or a different one. It makes the comparison only when it is fair: not for a run that came from an image, that used a live answer or that has live edits, and only if the recorded answers cover the run.

---

## Measured, not claimed

All figures are measured by the app or by the gates recorded in [design.md](.kiro/specs/chronoimage/design.md). Unless stated, headless Chrome 158, production build, 10-core laptop, default work factor 500.

| What | Measured |
|---|---|
| Guest compute per step | p50 44.0 ms; whole 12-step run p50 479.0 ms (n = 5) |
| Snapshot after a step (incremental capture) | p50 4.4 ms (n = 5 runs × 11 steps) |
| Per-step delta (chunks whose bytes changed) | 267–268 of 2,048 chunks, 1.04–1.05 MiB per step |
| In-memory store after the full run | 3,311 distinct chunks, 12.93 MiB (Node) |
| Fresh-instance restore (instantiate + write all chunks) | p50 2.35 ms, range 1.80–8.30 ms (n = 60) |
| Portable `.chrono` image of one snapshot, format version 1 (no module) | 224.0 KiB (step 1), 409.6 KiB (step 9), 469.9 KiB (final answer) |
| The same snapshot, format version 2 (with the 428,716-byte agent module, what a manual save writes) | 379.9 KiB (step 1), 564.3 KiB (step 9), 625.0 KiB (final answer); 158,350 to 159,680 bytes more than version 1 |
| Recovering step 9, one UI race (n = 5) | cold restart 314.0 ms, journal replay 312.7 ms, restore 2.4 ms; all 15 state hashes matched |
| What a real cold restart would also re-spend at step 9 | 11.14 s of LLM wait, 485 input + 203 output tokens, derived from the recorded values |
| Fork edit: B's strategy 0 → 1 at step 6 | top 10 lists differ in 7 of 7 steps; first differing answer delivered at step 8; 4 chunks (16.0 KiB) differ at the end; A's final hash equals the main run's |
| Fork edit: B's work factor 500 → 1000 at step 6 (strategy 0) | top 10 lists and answers identical in all 7 steps; 196 chunks differ at the end; B's guest compute 615 ms vs A's 331 ms (Node) |
| Offline check of the 8 configs B can get, fork at step 6 | 1.65–1.69 s in total (two runs) |

Three of these are worth reading carefully:

- **Snapshots are not small.** Each step changes about 1 MiB of the agent's memory, and the page says so step by step. What makes them practical is that capturing and restoring are cheap, not that they are tiny.
- **The image is not the delta.** A `.chrono` file holds one snapshot's distinct non-zero chunks, gzip-compressed (the memory is mostly sparse tables), plus the effect log and, from format version 2, the agent module; the per-step delta counts changed 4 KiB chunks in the in-memory store, uncompressed. The page shows both, separately.
- **A saved image now carries the module.** A manual save is format version 2 and includes `agent.wasm` (428,716 bytes raw). The file grows by about 158 to 160 KB, not by 428 KB, because the whole file is gzip-compressed (the module alone compresses to 158,908 bytes with Node's zlib; that is not its exact share inside the image's stream). The autosave of a run on the bundled agent stays format version 1, because the page already has the module; the autosave of a run on a module from a file is version 2. Measured in headless Chrome 158, production build, work factor 500, n = 3 fresh runs per step, with `node scripts/image-sizes.mjs` (from `web/`): the same snapshot as the autosave record (version 1) and as the manual save (version 2), each file gunzipped and its header read to confirm its version and module. The version 1 sizes equal the ones this README gave before version 2 existed.

Cold restart and journal replay take about the same compute time; the difference is the LLM wait and tokens a real cold restart pays for, which the page shows as derived from recorded values. After a fork the branches share most of their memory (2,044 of 2,048 chunks at the final answer): both read the same text into the same term graph, and only ranking, questions, answers and the config block differ. A work-factor edit changes more memory (more propagation rounds change the scores) but not the strategy-0 ranking, so the questions and answers stay the same.

---

## Run and test

```bash
cd web
npm install
npm run dev           # http://localhost:5173
```

Use the latest Chrome, Edge or Firefox. The app needs a secure context (https or localhost) for Web Crypto.

```bash
npm test              # unit + property tests against the real agent.wasm; the demo path offline
npm run smoke:guest   # guest ABI, counters per step, strategies, determinism
npm run check:ui      # production build in headless Chrome: run, pause, crash, race, fork edits and
                      # their effect, heatmap, image save, resume in a fresh browser context, guided
                      # demo, collapsed panels, tooltips, translate="no", autosave across reloads, an image of
                      # another module with its consent notice, a module that never returns, the simple view
                      # (the seven steps and the four-step demo walked, with the narrator checked at each step);
                      # check:ui:smalltalk for the theme
npm run gate1         # capture-cost measurement (Node)
npm run gate2         # per-step compute vs work factor (Node); gate2:browser for Chrome
npm run build         # web app → web/dist
npm run build:guest   # Rust agent → web/public/agent.wasm (needs the wasm32-unknown-unknown target)
```

Property-based tests (fast-check + Vitest) check four properties against the real `agent.wasm`: restore equivalence, fork isolation, image round trip with tamper detection (a changed byte is rejected and changes nothing: checked on 300 random byte flips plus every bit of the gzip header and trailer), and replay divergence detection. No automated test calls a real LLM.

### Recorded and Live

The app starts in **Recorded** mode with Live off. Recorded serves 18 real answers captured once from the live provider (`qwen/qwen3.8-flash` via OpenRouter, Dec 2, 2026), stored with model, provider, usage, cost, latency and date in `web/public/fixtures/recorded.json`. They cover the default path fully offline: the base run, a crash at any step, and the fork at step 6 into both strategies.

They are valid only for the frozen agent module (git tag `guest-frozen`). At another work factor the page runs the path offline first and names the step that would need Live: work factors 100, 250 and 1000 are fully covered; at 1 and 10 the strategy-1 branch needs Live from step 8.

For a fork edit, the page runs each of the 8 configs B can get offline from the chosen snapshot and disables the ones that need Live, with the step. Measured from the main run at work factor 500: at fork step 6, strategy 0 runs offline at every offered work factor and strategy 1 only at 500 (100, 250 and 1000 need Live from step 8); at fork step 3, strategy 1 needs Live from step 5 at every work factor; at fork step 9, strategy 1 runs offline at 500.

Live is optional. Locally, copy `.env.example` to `.env.local` at the repository root (gitignored) and set `LLM_API_KEY` and `LLM_MODEL`; `npm run dev` serves `/api/llm` from the same handler that runs on Vercel. `npm run record:fixtures` re-records the fixtures through it (real calls).

---

## How it works

- **Agent** (`guest/`): Rust `#![no_std]`, compiled to `wasm32-unknown-unknown`, no host imports, fixed 8 MiB memory with growth disabled. One `step()` call reads a segment, updates an open-addressing term table and a co-occurrence edge set, runs `work_factor` rounds of integer score propagation and writes the next prompt into its I/O region. Every return from `step()` is a safepoint; everything it needs to resume, including the pending question, lives in linear memory.
- **Engine** (`web/src/engine/`): memory as 2,048 chunks of 4 KiB, SHA-256 through Web Crypto, a content-addressed store with deduplication. Capture is incremental against a per-branch shadow copy (only changed chunks are hashed); restore checks every chunk before writing any, so a failed restore leaves nothing half-written.
- **Runtime** (`web/src/runtime/`, one Web Worker): the agent instances, the engine, the effect log and the Recorded/Live router. Replay serves logged answers only after checking the request hash and stops with `NonDeterminismDetected` on a mismatch.
- **Image** (`.chrono`): one gzip stream with a header (format version, agent module SHA-256, step, effect-log cursor, manifest), the agent module itself (format version 2; version 1 files, which carry only its hash, still open), every distinct non-zero chunk, the effect log up to the cursor, and SHA-256 digests over the content and over the compressed stream. Import verifies everything before it changes anything; a module that is not the page's own is inspected and then waits for your confirmation (see Limits).
- **LLM proxy** (`api/llm.ts`): one OpenAI-compatible chat-completions client. It forwards only the agent's own prompt template, from the same origin, at most 2 KiB with `max_tokens` 128. Reasoning is disabled, the reply is checked, and the key never leaves the function.

---

## What we revive from Smalltalk-80, and what we don't

**Revived**

- **The image**: a running program's complete state as data you can save, copy, move and resume elsewhere, here one agent's linear memory plus the log of what it was told.
- **Saving at a safe point and resuming exactly**: snapshots are taken between steps and restore bit for bit; every recovery is checked by hash.
- **Changing the live system while it runs**: the Inspector writes new values into the running agent's memory (a term's name or score) and the agent continues from them, with no stop, rebuild or restart. As with Smalltalk's image, only the image keeps such a change: after a crash, restore brings the edited state back, while cold restart and journal replay rebuild the run without it (replay stops with `NonDeterminismDetected` at the first question that only the edited memory asks).
- **Names and habits from its environment**: an *Inspector* that opens any snapshot, a *Transcript* of what happened, and a *notifier* when the agent dies, with *Proceed* restoring it.

**Not revived**

- The language, the object model, message sending and editing of running *code*: the agent's code is a fixed WebAssembly module, and live editing changes its data, not its behavior. Only fields whose layout is known for the frozen module can be edited (term names and scores), checked at startup against the agent's own state block.
- A whole system in one image. Here the image holds one agent and nothing else: no compiler, no class browser, no other processes.
- Snapshots at any instant. Smalltalk could save mid-computation, including its process stacks; ChronoImage captures only between steps, with no call stack (no Asyncify, no threads).
- The overlapping-window interface, mouse-driven menus and Smalltalk's visual style.

---

## Smalltalk-80 theme (visual homage)

Add `?theme=smalltalk` to the URL, or use the theme button in the header, for a look that nods to the 1-bit Smalltalk-80 environment: black, white and grays, a halftone background, framed windows with striped title bars, square corners and monospace type. It changes only colors, borders and type through CSS tokens; the logic and the agent are the same. Meaning does not depend on color: crash, warning and info notices have different border styles, selection is inverted, and the heatmap's cell kinds use different patterns. It is original CSS, with no fonts, images or other material from any Smalltalk system. The default theme stays the modern dark one. Both themes pass a WCAG AA contrast check on every visible text element, with all panels open (`npm run check:visual` for the default theme, `npm run check:contrast:smalltalk` for this one).

## Next steps

Not on the page today; each is listed so that nothing above is read as more than it is.

- **A chart of recovery time against the step of the crash.** The race measures one crash step at a time.
- **Undoing a live edit.** Today an edit is undone by writing the old value as another edit, or by starting a new run; the copy of the step as it was before the edit is not kept.
- **A watchdog for a module from a file that never returns.** Today there is none (see Limits).
- **Signed images.** Today a `.chrono` carries SHA-256 digests, which catch corruption but say nothing about who made the file.
- **Marking an edit in the bytes of a chunk.** The cell card shows the bytes of any chunk, but it does not mark the bytes an edit changed or show the chunk's fingerprint before and after.

## Limits

- Snapshots only at step boundaries; nothing is captured mid-step.
- A snapshot restores only into the module that took it (its SHA-256 must match). An image carries its module: the page's own module opens it as before, and a different module is not opened until you confirm it (next entries). Format version 1 files, which carry only the hash, still open, and only into that exact module.
- **What survives a reload.** The main branch's latest step is autosaved in this browser (IndexedDB) as a `.chrono` image, about 250 ms after the last finished step, or at most 1 s after the first step not yet saved if steps keep coming faster than that, so reloading within that time loses the last step or steps. After a reload the page offers **Resume** or **Discard**; nothing is resumed unless you press Resume, and autosave stays paused until you choose. Earlier snapshots, forks, the Transcript and the race results are not saved: the chunk store and the effect log live in the tab's memory and are lost on reload. Save a `.chrono` image to keep more or to move a run.
- **One slot.** There is a single autosave slot per browser profile, shared by all its tabs (the last writer wins). A private window, another browser or another device has its own, separate slot. "Clear saved state" deletes it.
- **When autosave cannot work** (no IndexedDB, blocked, quota exceeded, an image that no longer verifies) the page says so ("Autosave unavailable: …", or the typed error) and everything else keeps working; a refused image changes nothing and can be discarded.
- **Cost, measured.** In headless Chrome, a 13-step Run took a median 542 ms with autosave on and 540 ms with it off (n = 12 each, interleaved; the median with autosave is inside the range without it). Saving right after every step, before the 250 ms wait was added, measured 619 ms against 551 ms, and that is why it waits. One save, measured at step 13: export 34.5 ms (median), IndexedDB write 1.0 ms. The 1 s cap does not act in a 13-step Run (it lasts about 540 ms at work factor 500 and 940 ms at 1000); with the cap forced to 300 ms for a measurement, one mid-run save cost +34.0 ms (+6.2 % of a 13-step Run), so in a long continuous run the cap costs about one save per second (about 3.4 %, derived from the export time, not measured as a run). Another machine will give other numbers.
- **A resumed run has no history before its step.** An image carries one snapshot and the effect log, not the steps before it, so after Resume (or after dropping a file) "Race all three" is disabled with that reason and forks must start at the resumed step or later.
- Fixed 8 MiB memory, no growth; one effect kind (`llm`).
- **The cell card and the check after a restore were tested on the bundled agent.** The card names the state block, the config block and the input/output buffer from the module's own exports, and the term table only after the page confirmed that module's layout; the check of the final fingerprint needs the recorded answers, which only the bundled agent has. No module from a file was tested with them.
- Recorded answers exist for the frozen module, the work factors listed above and the fork at step 6; anything else needs Live. The fork panel says which edits those are.
- An image carries the effect log up to its step; after resuming, later answers come from the recording or from Live.
- **Integrity is not authenticity, and consent is not a guarantee.** The SHA-256 digests inside a `.chrono` catch corruption and tampering with a file that was valid; they say nothing about who made it. Images are not signed, so anyone can build a file that passes every check, including the effect log it carries. The consent notice, the "no imports" rule and the size caps reduce the risk; they do not make opening someone else's file safe, and this page does not claim that. Open only files from a source you trust.
- **A module that comes inside an image.** Before the notice is shown (no instance exists yet) the Worker checks: at most 1 MiB; a valid module with no imports (so it cannot reach the network, the page, storage or the API key), no start function (so nothing runs when it is instantiated), exactly one memory that is fixed (initial equal to maximum) and at most 128 pages (8 MiB), and the exports an agent needs (extra exports are allowed). A dropped file may be at most 16 MiB (checked on the file's size, before it is read) and may inflate to at most 16 MiB. These caps bound what a hostile file can make the page allocate; by themselves they are not a security boundary. The notice then shows the module's SHA-256 and size, says that it can still use the CPU without limit (if the tab stops responding, close it) and that images are not signed. Nothing is compiled or run until you press Confirm for that one file. Consent is not remembered: a saved run on a module from a file asks again when you Resume it. Cancel, New run, or opening another file drops the pending module and changes nothing.
- **A module that never returns (tested once, in one browser).** In headless Chrome 158 (`check:ui`), the real agent with its `step` function replaced by an endless loop passes the static checks and compiles. Pressing Confirm hangs the Worker. From reading the code (not instrumented), the only step that runs during Confirm is the check that decides whether the Inspector may edit the module, which runs one step on a fresh instance, so the loop most likely starts there, before the run is replaced. After 6 s the notice was still shown, nothing had resumed, and Confirm, Cancel, New run, Run and Step were disabled, so nothing in the page can stop it. The page itself stayed responsive (it still switched language) because the Worker is a separate thread. Closing or reloading the tab ends the Worker; after the reload the run that had been autosaved before (step 2 in the test) was offered. There is no timeout or watchdog. Not tested: a module that loops only at a later step (it would block the Worker during a Run in the same way, but that case was not run), other browsers, how long a browser lets such a tab keep consuming CPU, or its memory use.
- **A module from an image gets neither the recordings nor more of the proxy.** The recorded answers belong to the bundled agent. A module from a file gets none, even one with the same bytes as the recorded agent (its router has no recordings), so every new step needs Live and the page says so ("Recorded responses are not used for a module loaded from an image. Turn Live on to run it."). The proxy was not relaxed: it forwards only the two prompt templates the bundled agent generates (1 to 10 lowercase terms of 3 to 31 letters, at most 512 characters, `max_tokens` 128), and a module that asks anything else stops with the typed error `PromptNotAllowed` while Live stays on for the bundled agent. Not tested: a module that builds prompts matching the template to make the page send many requests; the proxy's small `max_tokens`, request cap and kill switch apply, and the provider-side spend limit is the real cap. The Inspector edits such a module only if the term table read from its memory matches its own state block; otherwise it is read-only and says why. "New run" always returns to the bundled agent. In the browser test the Live answers came from a test proxy replaying the recorded ones, so it shows the mechanism and says nothing about a real provider.
- No benchmark page: the planned benchmark sweep (Requirement 9) was cut in favour of repetitions in the recovery race.
- Measured on one machine; other hardware gives other numbers, which the page measures again.

---

## Dependencies

- **Agent:** Rust stable, `wasm32-unknown-unknown` target; no crates.
- **Runtime libraries (shipped):** React 19, React DOM 19, Comlink 4.
- **Build and test (not shipped):** Vite 8, @vitejs/plugin-react, TypeScript 6, Tailwind CSS 4 (@tailwindcss/postcss, PostCSS, Autoprefixer), Vitest 5 (@vitest/ui), fast-check 4, ESLint 10 (typescript-eslint, eslint-plugin-react-hooks, eslint-plugin-react-refresh, globals, @eslint/js), @noble/hashes (reference SHA-256 in a measurement gate only), @types/node, @types/react, @types/react-dom, @vitejs/devtools. Exact versions are in `web/package.json` and `web/package-lock.json`.
- **Browser APIs:** WebAssembly, Web Workers, Web Crypto (SHA-256), CompressionStream / DecompressionStream, `performance.now()`.
- **Services:** Vercel for hosting; OpenRouter for Live mode only (optional; the app runs without it).
- **Fonts and images:** none bundled; the page uses system fonts.

---

## Corpus and attribution

"Frankenstein; or, The Modern Prometheus" by Mary Shelley (1831 edition), public domain, from the digital edition by Standard Ebooks (https://standardebooks.org/ebooks/mary-shelley/frankenstein). The text was split into 12 segments with the distributor's front and back matter removed; it is compiled into the agent so that the module hash covers it.

Smalltalk-80 was created at Xerox PARC; it is credited here as the inspiration, and no Smalltalk code, image or artwork is used.

---

## Originality

All code, design and assets in this repository were created between Oct 30 and Dec 4, 2026 for this hackathon. No pre-existing project code was used. The pre-existing resources used are the third-party libraries listed above, the public-domain corpus, and the LLM provider for the recorded answers.

How it was built with Kiro (specs, steering, property tests, what went wrong): [docs/kiro-usage.md](docs/kiro-usage.md).

---

## License

MIT, see [LICENSE](LICENSE).
