# Requirements Document: Persistence and portable module (spec 2)

## Introduction

This spec extends the ChronoImage spec (`.kiro/specs/chronoimage/`) with two phases. Requirement numbering continues from 12.

- **Phase A (required): autosave and resume after reload.** The main branch's latest snapshot is saved automatically in the browser (IndexedDB) as a `.chrono` image, so reloading the page in the middle of a run no longer loses it. Resuming always needs the user's confirmation.
- **Phase B (conditional): the `.chrono` carries its own WebAssembly module.** An image can be resumed by a page whose bundled module is different, after explicit consent. Phase B starts only if Phase A is finished and green by Dec 3, 18:00 (Colombia time); otherwise it is documented as future work in the README Limits.

This spec amends three statements of the first spec and the steering:

- The first spec's Introduction lists "persistent storage beyond the downloadable image" as out of scope. After Phase A, the main branch's latest snapshot is stored in the browser; nothing else is.
- Requirement 10.2 ("the in-memory store is lost on reload") becomes: the main branch's latest snapshot survives a reload in the same browser profile; earlier snapshots, forks, the Transcript and race results do not.
- `determinism-and-honesty.md` says the UI states the limit "in-memory store lost on page reload". That line is updated (Requirement 17.4).

Out of scope: persisting forks, persisting the chunk store or earlier snapshots, several autosave slots, syncing between browsers or devices, signing images (authenticity), killing a runaway foreign module (a watchdog), and any change to the frozen guest or the proxy's prompt allow-list.

## Glossary

- **Autosave slot**: one record, key `autosave`, in the browser's IndexedDB: the bytes of a `.chrono` image plus metadata.
- **Autosave record**: `{ recordVersion, savedAt, step, workFactor, runLabel, moduleSha256, imageBytes, image }`.
- **Store**: the `AutosaveStore` interface (`read`, `write`, `clear`) behind which IndexedDB or an in-memory test double sits.
- **Resume notice**: the UI notice shown at load when the slot holds a record, with Resume and Discard.
- **Idle**: no import, restore or crash-restore is in progress. (Steps themselves may be running; see design.md, "Save policy".)
- **Loaded module**: the `agent.wasm` served with the page (SHA-256 `8bc4dab7…7be7`, the frozen module).
- **Embedded module**: WebAssembly bytes carried inside a version 2 image.
- **Foreign module**: an embedded module whose SHA-256 differs from the loaded module's.
- **Consent**: the user's explicit confirmation, for one file, to run a foreign module.

## Requirements

### Phase A

### Requirement 13: Autosave of the main branch

**User Story:** As a user, I want to reload the page in the middle of a run and continue it.

#### Acceptance Criteria

1. WHEN a step of the main branch completes and the Runtime is idle, THE Runtime SHALL save the main branch's latest snapshot into the autosave slot, using `exportImage` (the same code path as a manual export).
2. WHEN a live edit re-captures the main branch's current snapshot, THE Runtime SHALL save it as in 13.1.
3. THE autosave record SHALL hold the image bytes and these metadata: save time, step, work factor, run label (Live or Recorded), module SHA-256 and image size in bytes.
4. IF another save trigger occurs while a save is in progress, THEN THE Runtime SHALL NOT start a second save; WHEN the first finishes, THE Runtime SHALL save only the latest snapshot (coalescing).
5. WHILE an image import or a restore is in progress, or while the Resume notice is unresolved, THE Runtime SHALL NOT write the autosave slot.
6. WHEN a write replaces the slot, THE Store SHALL replace the whole record in one transaction, so a failed write leaves the previous record intact.
7. THE Runtime SHALL NOT persist forked branches, and THE UI SHALL state that forks are not autosaved.

### Requirement 14: Resume on load

**User Story:** As a user, I want to decide whether to continue a saved run, so that nothing starts or is overwritten by surprise.

#### Acceptance Criteria

1. WHEN the app starts and the autosave slot holds a record, THE UI SHALL show the Resume notice with the saved step, the save time, the image size, the work factor and the run label, and the buttons Resume and Discard.
2. THE Runtime SHALL NOT resume a saved run unless the user presses Resume.
3. WHEN the user presses Resume, THE Runtime SHALL verify the image with `importImage` and resume the main branch at the saved step; THE UI SHALL show the measured verification and restore times and SHALL say that the run in memory was replaced.
4. WHEN the user presses Discard, THE Runtime SHALL delete the slot and resume autosaving.
5. WHILE the Resume notice is unresolved, THE UI SHALL show that autosave is paused until the user chooses.
6. AFTER a Resume, THE Runtime SHALL continue autosaving from the next completed step.

### Requirement 15: Failures never break the app

**User Story:** As a user, I want the app to keep working when the browser refuses to store data.

#### Acceptance Criteria

1. IF IndexedDB is not available or the open request fails or is blocked, THEN THE Runtime SHALL disable autosave, THE UI SHALL show a neutral notice "Autosave unavailable: <reason>", and every other function SHALL work as before.
2. IF a write fails (quota exceeded or any other error), THEN THE Runtime SHALL keep the previous record, THE UI SHALL show the reason in the autosave status, and THE Runtime SHALL try again at the next trigger.
3. IF the saved image is corrupt or incompatible, THEN `importImage` SHALL reject it with its typed error, THE UI SHALL show the reason and offer Discard, and THE Runtime SHALL change no state.
4. IF the record is not a valid autosave record (wrong shape or version), THEN THE Runtime SHALL treat it as corrupt as in 15.3.
5. NO autosave failure SHALL stop, delay or alter a step, a crash, a restore or a fork.

### Requirement 16: Visible, measured and private

**User Story:** As a judge, I want to see what is stored, what it cost, and to clear it.

#### Acceptance Criteria

1. THE UI SHALL show the autosave status: the last saved step and time, the measured save time (export plus write, from `performance.now()`), and after a resume the measured verification and restore times.
2. THE UI SHALL show a visible "Clear saved state" button; WHEN pressed, THE Runtime SHALL delete the slot.
3. THE UI SHALL state, in English and Spanish, that the main branch's latest step is autosaved in this browser, and that earlier snapshots, forks, the Transcript and race results are not.
4. THE autosave data SHALL stay in the browser: no network request SHALL carry it. THE LLM key SHALL never be in the image or the record (Requirement 8.6).
5. THE README SHALL state that another browser profile, a private window and another device have their own, separate slot, and that all tabs of one profile share one slot (last writer wins).

### Requirement 17: Tests, storage seam and documentation

#### Acceptance Criteria

1. THE Runtime SHALL reach storage only through the `AutosaveStore` interface; THE project SHALL add no runtime dependency.
2. THE unit tests SHALL use an in-memory Store and cover: save, coalescing, an unresolved notice pausing autosave, quota exceeded, a corrupt image and a malformed record.
3. `check:ui` SHALL cover, in Chrome with a real reload: run to step 9, reload, see the notice, Resume, run to the end, and compare the final result and memory hash with an uninterrupted run; the Discard path; and the path with IndexedDB unavailable. It SHALL pass in both themes.
4. THE README (Limits), `determinism-and-honesty.md` and the UI texts that say "lost on reload" SHALL be updated to: the main branch is autosaved in this browser; forks are not.
5. THE project SHALL measure the cost of autosave on a full 13-step run, with and without it, and report the result as measured (including an unfavorable one). IT SHALL NOT assert a target before measuring.
6. WHEN a UI change is intentional, THE visual baselines SHALL be recaptured and the reason written in `web/tests/visual/README.md`.

### Requirement 18: A resumed run says what it lacks

**User Story:** As a user who just resumed, I want clear messages instead of raw errors.

An image carries one snapshot and the effect log, not the steps before it. Measured (Dec 2, Node): after resuming step 9, Run, crash, fork at step 9, fork coverage and live edit work; "Race all three" throws an untyped `Error: No prompt recorded for effect 0`, and "fork at step 6" says "Run the agent to step 6" although the run is at step 9.

#### Acceptance Criteria

1. WHEN the run was resumed from an image or from autosave, THE Race SHALL NOT throw an untyped error: it SHALL fail with `InvalidAction` and the reason "the steps before N are not in the image", or the UI SHALL disable it with that reason.
2. WHEN a fork step has no snapshot because the run was resumed, THE UI SHALL say that the run starts at the resumed step.

### Phase B (starts only under the gate in the Introduction)

### Requirement 19: Image format version 2

**User Story:** As a user, I want an image to be resumable by an app that has a different module.

#### Acceptance Criteria

1. WHEN exporting for download, THE Engine SHALL write format version 2: the version 1 body plus the module bytes (their length named in the header), covered by every existing digest (the gzip FEXTRA digest and the body's SHA-256 trailer).
2. THE importer SHALL keep reading version 1 images exactly as today.
3. WHEN reading version 2, THE importer SHALL check that SHA-256 of the embedded bytes equals `header.moduleSha256`, and SHALL raise `IntegrityError` otherwise.
4. IF any byte of a version 2 image, the embedded module included, is altered, THEN THE importer SHALL reject it and change no state.
5. THE change SHALL NOT weaken, remove or reorder any existing integrity check (the outer digest is still checked before decompression).
6. WHEN the active module is not the loaded module, THE autosave SHALL write version 2, so the record is resumable.

### Requirement 20: Validating an embedded module

**User Story:** As a user, I want a file's module checked before anything runs.

#### Acceptance Criteria

1. WHEN an image's `moduleSha256` differs from the loaded module's and the image embeds a module, THE importer SHALL check, without instantiating or executing it: hash match (19.3); module size ≤ 1 MiB; inflated image size ≤ 16 MiB (enforced while decompressing); no imports; no start section; every export `guest.ts` requires, with the right kind (extra exports are allowed: the frozen module has three more, `heap_base`, `state_entry_count` and `state_entry_size`; a first draft said "exactly" and would have rejected the frozen module itself); exactly one memory, not shared, with initial equal to maximum and at most 128 pages (8 MiB).
2. IF any check fails, THEN THE importer SHALL raise a typed `ModuleRejected` error naming the failed check, and change no state.
3. WHEN the user has consented (Requirement 21), THE Runtime SHALL instantiate the module in a fresh instance, restore the snapshot into it and check that the state block parses; IF this fails, THEN it SHALL raise a typed error, discard the instance and leave the current run untouched.
4. IF a version 1 image, or a version 2 image without an embedded module, has a different module hash, THEN THE importer SHALL raise `ModuleMismatch` as today.
5. THE UI SHALL refuse a dropped file larger than 16 MiB before reading it.

### Requirement 21: Consent before running a file's code

**User Story:** As a user, I do not want a dropped file to start running code by itself.

#### Acceptance Criteria

1. THE Runtime SHALL NOT instantiate or execute a foreign module until the user presses Confirm for that file.
2. WHEN a valid foreign module is found, THE UI SHALL show a notice with the module's SHA-256 and size, the sentence "It has no imports, so it cannot reach the network, the page, storage or the API key", a warning that it can still use CPU without limit (and that if the tab stops responding it must be closed), and a reminder that images are not signed. It SHALL offer Confirm and Cancel.
3. WHEN the user presses Cancel, or loads another file, THE Runtime SHALL discard the pending import and change no state.
4. Consent SHALL apply to that one file; THE Runtime SHALL NOT remember it. A Resume of an autosave that embeds a foreign module SHALL ask again.
5. WHILE a consent notice is unresolved, THE Runtime SHALL NOT write the autosave slot.

### Requirement 22: Rules for a module that is not the frozen one

#### Acceptance Criteria

1. THE recorded fixtures SHALL apply only to a module whose SHA-256 equals the fixtures' `moduleSha256`; for a foreign module, new steps SHALL need Live and THE UI SHALL say so (existing "Needs Live" notice).
2. THE proxy SHALL NOT be relaxed: IF it refuses a foreign module's prompt (`prompt_not_allowed`), THEN THE UI SHALL say that the module's prompts are not on the proxy's allow-list, and the run SHALL stop with a typed error.
3. THE Inspector SHALL allow live editing only when the term-table layout is verified against that module's own state block; otherwise it SHALL be read-only and say why.
4. THE UI SHALL show the active module's SHA-256 and label it "from an image" when it is not the bundled one. "New run" SHALL return to the bundled module.

### Requirement 23: Phase B tests

#### Acceptance Criteria

1. THE image property tests SHALL be extended: round trip of version 2; any altered byte rejected, the embedded module included; hash mismatch; a module with imports; with a start section; with a growable memory; a missing export; an oversize module; an inflated size over the cap; version 1 still readable.
2. THE project SHALL include a real test: export with the frozen module, open the file in a page whose bundled module is different (same code with an appended custom section, so a different SHA-256), see the consent notice, Confirm, run to the end, and get the same final memory hash as the original run.

### Process

### Requirement 24: Hooks and write-up

#### Acceptance Criteria

1. THE repository SHALL contain Kiro hooks A and B in `.kiro/hooks/`, committed, created before Phase A starts (original Task 23).
2. `docs/kiro-usage.md` SHALL record, with dates and real examples, what each hook caught and did not catch, each problem found, and that an external audit (Claude) reviewed the app and wrote this task. IT SHALL NOT claim impact that was not observed.
3. IF an MCP server is enabled, THEN `docs/kiro-usage.md` SHALL record what it allowed and what it did not.
