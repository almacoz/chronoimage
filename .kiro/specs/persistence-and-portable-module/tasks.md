# Implementation Plan: Persistence and portable module (spec 2)

Dates are Colombia time (UTC-5). Today is Wed Dec 2. Hard dates: Phase B may start only if Phase A is done and green by **Thu Dec 3, 18:00**. Freeze at **Fri Dec 4, 17:00**; the first spec aims to submit by noon.

Nothing below starts until the author approves this spec.

Every task: small commits, one logical change each; `npm test` stays green; no new runtime dependency; every new UI text in English and Spanish (`{ en, es }`, `es: typeof en`); no metric value written by hand.

## Phase A (required): DONE Dec 3, 2026, 01:29 (Checkpoint A green)

Deviations from the plan, all recorded in `docs/kiro-usage.md`: Discard and "Clear saved state" share one method (`clearAutosave`), so there is no separate `discardAutosave`; Gate A1 failed its first test, so a save waits for 250 ms of quiet (`AUTOSAVE_QUIET_MS`) instead of starting right after each step; the race bars are pinned during the visual capture.

- [x] 0. Kiro hooks A and B (original Task 23), created and committed **before** Task 1
  - Hook A: on save of `guest/**` or `web/src/engine/**`, run the engine tests and report failures
  - Hook B: on save of `web/src/ui/**`, report numeric literals that look like hardcoded metrics (candidates, not a verdict; the copy files hold legitimate numbers)
  - Created with the `createHook` tool, which writes `.kiro/hooks/<id>.json`. This agent cannot operate the Kiro Hooks panel; if the author needs them created there, the same JSON can be recreated by hand
  - Use them during Phases A and B; in `docs/kiro-usage.md` record, with real examples and dates, what each caught and did not catch
  - _Requirements: 24.1, 24.2_
- [x] 1. `autosave.ts`: types, typed errors, `AutosaveStore`, `MemoryStore` (with failure injection), `AutosaveController` (states, coalescing, pause rules)
  - [x]* 1.1 Unit tests against `MemoryStore`: save, coalescing, pending record pauses, Discard resumes, quota exceeded, corrupt image, malformed record, no key-like string in the record
    - **Validates: Requirements 13.1, 13.4, 13.5, 13.6, 14.4, 14.5, 15.2, 15.3, 15.4, 16.4, 17.2**
- [x] 2. Wire into `api.ts` and the Worker
  - `Loaders.autosave?: AutosaveStore` (absent in existing tests), triggers from main-branch `step` and `edit` events, `resumeAutosave`, `discardAutosave`, `clearAutosave`, `AppState.autosave` (status, pending meta, last saved with measured export and write times, last error)
  - `autosaveIdb.ts` (`IndexedDbStore`, one transaction per write); Worker passes it when `indexedDB` exists, otherwise an unavailable store with the reason
  - Autosave errors are caught and become status; a step never awaits or fails because of a save
  - [x]* 2.1 Property: resuming from a saved step and running to the end gives the uninterrupted run's final memory hash, for random saved steps
    - **Validates: Requirements 14.3, 14.6**
  - _Requirements: 13.1, 13.2, 13.3, 14.2, 14.3, 14.6, 15.1, 15.5_
- [x] 3. UI: autosave status and Resume notice
  - Notice at the top (step, time, size, work factor, label, "replaces the run in memory", Resume, Discard, "autosave paused"), status line and "Clear saved state" in the Image panel, "forks are not autosaved"
  - Rewrite the three "lost on reload" texts (`ImagePanel`, `App` limits, `Notifier`) in both languages
  - _Requirements: 13.7, 14.1, 14.4, 14.5, 15.1, 15.3, 16.1, 16.2, 16.3_
- [x] 4. Requirement 18: race and fork messages after a resume
  - `api.race` throws `InvalidAction` when the steps before the crash step are not in the run; the UI disables Race with the reason; the fork editor names the resumed step
  - [x]* 4.1 Unit tests: race after resume gives `InvalidAction`; fork step below the resumed step gives the new message
    - **Validates: Requirements 18.1, 18.2**
- [x] 5. `check:ui`: real reload in Chrome
  - Scenario 1: run to 9, reload, notice, Resume, run to the end, final hash equals an uninterrupted run's
  - Scenario 2: reload, Discard, slot empty, a new run saves again
  - Scenario 3: `indexedDB` removed before load, neutral notice, full run completes
  - Each scenario in a fresh browser context; default and Smalltalk themes
  - Do not use CDP key events for Escape (measured Dec 2: they slow the Worker about 5×)
  - _Requirements: 17.3_
- [x] 6. **Gate A1**: measure the cost of autosave on a full run in Chrome
  - 13-step path, autosave on and off, n ≥ 10 each, interleaved; record medians and ranges in `docs/kiro-usage.md`
  - Apply the decision rule in design.md (keep per-step coalesced saves, or switch to a 250 ms quiet period and measure again). Report an unfavorable result as it is
  - _Requirements: 17.5_
- [x] 7. Docs for Phase A
  - README Limits (autosave, one slot per profile, tabs share it, private windows separate), `determinism-and-honesty.md` limits line, `docs/kiro-usage.md` entries with dates and real problems; mention that the external audit (Claude) reviewed the app and wrote this task
  - Recapture the visual baselines (the Image panel and the top of the page change); write the reason in `web/tests/visual/README.md`
  - _Requirements: 16.5, 17.4, 17.6, 24.2_
- [x] 8. **Checkpoint A**: `npm test`, `check:ui`, `check:ui:smalltalk`, `check:visual`, `check:contrast:smalltalk` all green; report to the author. Phase B may start only now, and only if it is before Dec 3, 18:00.

## Phase B (conditional)

If the checkpoint is not green by Dec 3, 18:00: do not start. Add to README Limits "Images do not carry their own module (planned: format version 2)" and stop.

- [x] 9. `moduleInspect.ts`: pure section walk (imports, start section, memory limits and flags, export names and kinds) plus size caps as named constants
  - [x]* 9.1 (`moduleInspect.test.ts`, 10 tests, incl. a random-input check that nothing but `ModuleRejected` is thrown) Unit tests with a byte builder: an import, a start section, a growable memory, a shared memory, two memories, a missing export, an export of the wrong kind, over the size cap, the frozen module (accepted)
    - **Validates: Requirements 20.1, 20.2**
- [x] 10. Image format version 2 in `image.ts`
  - Module bytes after the payload chunks, `header.module.bytes`, hash check of the embedded bytes, inflate with a running size cap, `ModuleRejectedError`; version 1 reader untouched
  - Keep the outer digest first and every existing check in place
  - [x]* 10.1 (`imageV2.test.ts`: round trip as a property, 300 random byte flips, every bit of the gzip header and trailer, the module swapped, size limits) Extend Property 3: v2 round trip; any altered byte rejected, the embedded module included; hash mismatch; inflated size over the cap; version 1 still readable
    - **Validates: Requirements 19.1, 19.2, 19.3, 19.4, 19.5, 20.1, 23.1**
- [x] 11. Module-aware runtime in `api.ts`
  - `active = { module, hash, bytes, foreign }`; `boot()` returns to the bundled module; `openImage`, `confirmForeignModule`, `cancelForeignModule`; pending import held in the Worker, autosave paused while it exists; autosave writes v2 only for a foreign module (or always, if the author decides so)
  - `verifyTermLayout` gated by the check itself, not by the frozen hash; "Needs Live" and the proxy-refusal message for a foreign module
  - [x]* 11.1 (`foreignModule.test.ts`, 20 tests) Unit tests: nothing is instantiated before confirmation; Cancel changes nothing; a state block that does not parse after consent leaves the run intact; fixtures are not used for a foreign module; editing is read-only unless the layout verifies
    - **Validates: Requirements 20.3, 21.1, 21.3, 22.1, 22.3**
  - _Requirements: 19.6, 21.4, 21.5, 22.1, 22.2, 22.3, 22.4_
- [x] 12. UI: consent notice and module label
  - Hash and size, the no-imports sentence, the CPU warning, "images are not signed", Confirm and Cancel; module hash shown with "from an image"; refuse files over 16 MiB before reading
  - _Requirements: 20.5, 21.2, 21.3, 22.4_
- [x] 13. Real test in `check:ui`
  - Export with the frozen module; open a fresh context whose bundled module is the frozen one plus a custom section (served by Chrome `Fetch` interception); consent notice appears, nothing runs before Confirm; Confirm; run to the end; final hash equals the original run's; Cancel path changes nothing
  - _Requirements: 21.1, 23.2_
- [x] 14. Docs for Phase B: README (format version 2, consent, caps and why, the proxy stays closed), `docs/kiro-usage.md`, visual baselines if the UI changed (reason written)
  - _Requirements: 17.6, 24.2_
- [x] 15. **Checkpoint B**: all suites green as in Task 8, report to the author.

## Close

- [x] 16. Optional MCP (original Task 24): enable only if it helps verify the UI or look up docs; record what it allowed and what it did not in `docs/kiro-usage.md`, or record that none was enabled
  - _Requirements: 24.3_
- [x] 17. Final run of `npm test`, `check:ui`, `check:ui:smalltalk`; update `docs/kiro-usage.md` with each step, dated, including the real problems (last run Dec 3, 19:31 to 19:39: 443 tests, 51 of 51 in each theme, with the author's browser open; see the Checkpoint C entry)
- [ ] 18. Freeze by Fri Dec 4, 17:00 (Colombia). After the author submits, no more edits.
