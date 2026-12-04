# Requirements Document: Narrative (spec 3)

## Introduction
Spec 3 changes how ChronoImage presents itself and adds the audit tools the new story needs. Numbering continues from spec 2 (which ends at 24). It starts after the freeze of Dec 3 was lifted by the author; branch `narrative`, from `main` (which includes Phase B, the live-edit refresh fix `11fa44a` by Claude, and Claude's README rewrite as committed in `9a3a4a1`).

**Goal.** A jury member understands in the first minute, without knowing what a chunk or a snapshot is, that ChronoImage is a tool to audit and recover AI agents, inspired by Smalltalk-80's image.

**Priorities.** P1 (target Dec 3, 18:00): Requirements 25 to 32 and 33. P2 (Dec 3, 23:00): 34 to 36. P3 (Dec 4, 02:00, only if time is left): 37. Checkpoint C by Dec 4, 06:00; whatever is not green is reverted or left on another branch.

**Out of scope.** The ~1.7 s pause when pressing Step at step 7 (Claude is fixing it in the Worker). The README paragraphs Claude rewrote: the introduction, "Where this could be useful" and "What would make it practical". Signing images. Any claim about other tools' speed.

## Glossary
- **Plain first**: the everyday word first, the technical term after it and in parentheses when needed ("copy of the memory (snapshot)", "piece (chunk)", "fingerprint (SHA-256)").
- **Verifiable copy (not signed)**: how a `.chrono` file is named in the page and the README.
- **Next step**: how anything that does not exist yet in the page is described, never in the present tense.

## Requirements

### Requirement 25: Header that says what this is
1. THE header SHALL show the title "ChronoImage", the hook ("Inspect, rewind and hand over an AI agent's whole memory: Smalltalk-80's image, rescued for auditing AI agents."), the second line ("A trace shows what an agent said. An image shows what it had in memory when it said it.") and, smaller, the third line ("The AI model is never touched: we capture the memory of the program that uses it."), each in English and Spanish.
2. BELOW the header THE page SHALL show a three-step strip, "Copy", "Keep", "Revive", each in plain language, with a drawing (own SVG, no library): memory box, grid with some pieces highlighted, list of fingerprints, file, new agent.
3. WHEN the page has a running state, THE strip and the drawing SHALL take every figure (number of pieces, pieces that changed) from the current run; WHEN a figure is not available yet, THE page SHALL NOT show it.
4. THE former technical subtitle SHALL move into a collapsed "More detail" element.
5. THE bold line under the README title SHALL match the hook.

### Requirement 26: The guided demo is an audit case
1. THE guided demo SHALL have seven steps with plain titles: "The agent works", "Something goes wrong (it falls at step 9)", "Recover it without repeating anything", "Continue from the copy", "Review its memory and correct it", "Try what would have happened", "Hand the image to someone else".
2. EACH step description SHALL be one sentence saying what happens and which audit question it answers ("What did it know at step 9?", "Since when does it believe this?", "What would it have done without this fact?").
3. THE panels SHALL keep the Smalltalk names (Inspector, Transcript, Image) and each SHALL carry a plain subtitle saying what is audited there.

### Requirement 27: Recovery race with names that explain themselves
1. THE three methods SHALL be named "Start from zero", "Replay with the saved answers" (log replay, the method durable-execution tools use) and "Paste the copy" (ChronoImage), each with one plain sentence.
2. ABOVE the table THE page SHALL state the conclusion in one sentence using the numbers of the run just measured: whether the three end in the same state (equal fingerprints), the time of replay, the time of pasting the copy, and, for starting from zero, the wait for the AI and the cost, marked "derived from the recording".
3. THE page SHALL NOT claim to be faster than any named tool: the comparison is against a log replay implemented here.
4. THE cost box SHALL be shown at normal text size.

### Requirement 28: Memory panel
1. THE panel subtitle SHALL read "The agent's memory in N pieces of 4 KiB. Each cell is one piece." (N from the run).
2. THE legend SHALL have three states: changed in this step, same as the previous step, empty (zeros).
3. WHEN the selected snapshot has no previous step in this session (after resuming from an image or the autosave, or the first snapshot), THE panel SHALL say "first copy of this session: there is no earlier step to compare" and SHALL paint cells as with data or empty; THE count of changed pieces SHALL NOT be shown for it.
4. A test SHALL fail against the code before this requirement (an all-changed map after a resume).

### Requirement 29: Autosave status after Resume
1. AFTER a successful Resume THE autosave strip SHALL say what happened and what comes next ("Resumed step 13 (verified in X, restored in Y). The next step will be saved automatically."), and SHALL NOT say "nothing saved yet" while the slot holds the record.

### Requirement 30: The fork in plain words
1. THE fork panel SHALL open with "Like a saved game: from step N the run is played twice. A is the same as before (the control) and B with another strategy."
2. THE page SHALL explain strategy 0 and strategy 1 in one sentence each, checked against the agent's code (strategy 0 ranks terms by degree and asks "Segment analysis"; strategy 1 ranks by score and asks "Thematic focus").
3. THE line stating that A ends identical to the main run SHALL appear first in the effect panel, as the check that the copy is exact.

### Requirement 31: Editing live, understood and checked
1. `check:ui` SHALL, after "Write into memory", check that the Inspector's table and the editor show the new name and score (the earlier check looked only at the Transcript).
2. AFTER an edit THE Inspector SHALL show the branch's "Next question to the AI" (its pending prompt) with edited terms highlighted, updated at every step.
3. WHEN that question has no recorded answer in Recorded mode, THE page SHALL say in plain language: "This question uses your edit («zebrafish»); there is no recorded answer for it, which shows that the agent changed. Turn on Live LLM so the AI answers it." The request hash SHALL be in a collapsed detail.
4. THE Inspector SHALL say which edits affect the next question: with strategy 0 a score does not change the ranking (the agent continues with recorded answers); a name inside the top 10 does; with strategy 1 the score does too. A test SHALL confirm each case against the real agent.

### Requirement 32: Search the memory over time
1. THE Inspector SHALL offer a read-only search field for a word. FOR every snapshot of the branch THE result SHALL show: whether the word exists, its score, its degree, its place in the top 10 and the chunk holding its row; and SHALL highlight the step where it entered and where it left the top 10.
2. WHEN the word was renamed by a live edit, THE search SHALL follow the row (slot), not the text, and SHALL say so.
3. EVERYTHING SHALL be read from the snapshots, with no AI call. `check:ui` SHALL search "felix", and "father" after renaming it. WHEN it exists, THE README sentence listing the search as a next step SHALL say that it exists.

### Requirement 33: Language, honesty and words (applies to every requirement)
1. EVERY new text SHALL exist in English and Spanish through the typed copy system; `check:ui` SHALL keep requiring that ENG, ESP, ENG leaves the page text identical.
2. NO figure SHALL be written by hand: each comes from a measurement of this session, from the provider, or is marked "derived from recorded values".
3. THE page and the README SHALL NOT use "first", "only", "nobody", "next level", "revolutionary", nor "proof" or "evidence" in a legal sense, **to claim something about the project against others** ("the first tool", "the only way", "nobody else can"). The rule is for claims, not for technical uses ("only the main branch is autosaved", "first snapshot of a session"): occurrences are not reviewed one by one; the check looks only for those that claim something about the project against others, and lists what it finds.
4. THE `.chrono` file SHALL be called "a verifiable copy (not signed)". ANYTHING not yet in the page SHALL be written as a "next step".
5. BOTH themes SHALL keep WCAG AA contrast; THE visual baseline SHALL be re-based with the reason written; EACH finding SHALL be in `docs/kiro-usage.md`.

### Requirement 34 (P2): Recovery time as the run gets longer
1. THE page SHALL draw a small chart, measured live, of recovery time against the step of the crash (for example 3, 6, 9, 12) for "Replay with the saved answers" and "Paste the copy", with n and the range visible and no extrapolation.
2. WHEN a step cannot be measured offline, THE chart SHALL NOT draw it.

### Requirement 35 (P2): Where an edit lives
1. NEXT to each edit THE page SHALL show the index of the chunk that changed (and the byte offset).
2. WHEN it is pressed, THE memory map SHALL highlight that cell and a read-only view SHALL open with the chunk in hexadecimal and text, the edited bytes marked, and its fingerprint before and after. NOTHING SHALL be written from that view.

### Requirement 36 (P2): Undo
1. EACH edit in the list SHALL offer "Revert value" (writes the "from" values as one more live edit; it does not erase history) and "Go back to before this edit" (when the branch has moved on, a branch from the copy before the edit).
2. THE runtime SHALL keep the manifest that an edit replaces, so both versions exist and can be compared with the fork's effect panel.
3. THE README SHALL say that "forgetting" a word is not possible without changing the agent.

### Requirement 37 (P3): A watchdog for a module from a file
1. WHEN a step or the layout check of a module from a file runs longer than a limit proposed from measured steps, THE runtime SHALL end the Worker, raise a typed error and offer to resume the last autosave.
### Requirement 48 (U1, added Dec 3 after the priority change): The narrator
1. A strip inside the sticky demo bar SHALL say, in a polite live region, two plain sentences about the last action and the measured figure of that action, and SHALL offer "Look at it here →", which scrolls to the panel concerned and frames it with the demo's red frame.
2. THE sentences SHALL be a pure function of the Transcript's last action and the engine's state, in English and Spanish; WHEN a figure is not available THE narrator SHALL say nothing in its place; errors SHALL NOT be narrated (see 49).
3. THE race sentence SHALL be the table's headline word for word (one source, `raceHeadline.ts`).
### Requirement 49 (U2): Errors in plain words, shown once
1. A typed error SHALL be shown as a sentence of what happened and why, with the button that resolves it when there is one, and its technical name and message in a folded "Technical detail".
2. AN error that is not on the list SHALL still say "Something did not work as expected. Nothing was changed."
3. THE same error SHALL NOT be shown twice (the page's top error and the branch's own error in the Run panel). `check:ui` SHALL require that the visible text does not contain `InvalidAction` after the case the runtime really raises.
### Requirement 50 (U3): A short demo for an opened image
1. WHEN the main run begins from an image THE demo SHALL be four steps (continue, review, fork, save) in which no step offers an action that would fail, and SHALL say that the race is not offered because an image does not carry the steps before it.
2. "Start the demo from zero" SHALL give the seven-step demo back.
### Requirement 51 (U4): A simple view, and the whole page on a button
1. A first visit SHALL start in the simple view: the header, "How it works", the demo, the narrator and only the panel(s) of the demo's current step. The current step SHALL be shown large (its number out of the total, title, sentence and button); the other steps are the pills of the bar at the top.
2. A visible button ("View the whole page" / "Simple view", ENG and ESP) SHALL switch views. THE choice SHALL be kept in localStorage (a failure to read or write it SHALL NOT stop the page); `?view=full` or `?view=simple` in the address SHALL override it for that load and is removed from the address when the user chooses. In the full view the page is as it was before U4.
3. THE panels of each step SHALL be: run and proceed, the Run panel; crash and race, the recovery panel; review, the Inspector and the Memory panel (the red edited cells live there); fork, the Fork panel; save, the Image panel; the four-step demo uses the same. A step the page does not know SHALL show every panel. When every step is done the last one stays, with its manual note.
4. THE panels that are not shown SHALL stay in the page, hidden, with their ids and contents.
5. "Look at it here →", and what each demo button reveals, SHALL show the panel they point to even when it is not the current step's (Memory included), and SHALL scroll to it only once it is shown. That extra panel stays until the user chooses a view or another button shows another panel.
6. `check:ui` SHALL load the page with `view=full` (the baseline is the full page) and SHALL walk the seven steps and the four steps in the simple view, checking at each one that exactly the expected panels are shown (the step's own plus the one the last button showed).
### Requirement 52 (closing review, Dec 3 evening): Refusals say what to do
1. EVERY refusal the live editor and the word search can get from the runtime (a word that already exists, a word of the wrong shape, a score out of range, a search that is not one word, a branch that already finished, an edit that changes nothing, a row with no word, live editing or the search unavailable) SHALL be shown as its own sentence in English and Spanish, with the technical name and message folded below it (not only in a tooltip).
2. A refusal that is not on the list SHALL be shown with the translated runtime text when there is one, and otherwise with a sentence that says the reason is in the technical detail; it SHALL NOT be only "That cannot be done right now."
### Requirement 53 (closing review): The demo does what it promises
1. Step 5 ("Review its memory") SHALL promise only reading and searching: a finished run refuses an edit. Step 6 ("Correct and test what would have happened") SHALL promise that a word of branch B can be corrected in the Inspector before both branches run, and the fork step SHALL show the Inspector next to the Fork panel, on branch B at its latest step with the editor visible.
2. WHEN the edit dialog opens during the demo, step 6 SHALL count as done.
3. In the simple view the collapsible panels a step uses SHALL be open when the demo arrives at it.
### Requirement 54 (closing review): Step 4 answers its question
1. AFTER a crash, a restore and the final step with no new run or image in between, THE narrator SHALL say that the copy was pasted (with the measured restore time) and how many steps were not repeated.
2. THE page SHALL then run the whole job again in the background, behind the user's actions, and the narrator SHALL say whether the final memory has the same fingerprint, or that it differs. The check SHALL NOT be made, and the narrator SHALL say nothing about it, when it would not be a fair comparison (the run is not finished, came from an image, used a live answer, has live edits, or the recording does not cover it).
### Requirement 55 (closing review): The narrator does not assure what it does not know
1. AFTER a rename, THE narrator SHALL say that the agent will use the word only when the renamed row is among its 10 main words under that branch's strategy (known at the edit from the term table); SHALL say that the next question does not change when it is not; and SHALL use an if-sentence when it could not be read.
2. THE edit dialog SHALL say how many words the stopped question carries, not the agent's usual number.
3. AFTER a search, THE narrator SHALL say what it found (entered the top 10 at step N and left at M, or is still in it, or was never in it, or is in no copy) and the chunk of its row, for as long as nothing else has happened.
### Requirement 56 (closing review): One number format
1. EVERY number on the page SHALL use the page's one format: the English thousands separator and the decimal point, in both languages. The cell card and its labels follow it.
### Requirement 57 (closing review): The simple view says only what there is to say
1. IN the simple view the autosave strip SHALL appear only once there is something to say (a first save, a resume, a failure), in one line and without the paragraph about its scope; the notice to resume SHALL always appear.
2. WHEN every step is done THE large card SHALL say "Demo complete", say what to try next and offer the button for the whole page.

