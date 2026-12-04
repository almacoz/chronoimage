# Implementation Plan: Narrative (spec 3)

One commit per task, no push, no merge. After each task: `tsc`, `eslint`, `npm test`; `check:ui` where the page changed. Every task ends with an entry in `docs/kiro-usage.md` (what changed, what was measured, what was not covered). Tests that pin a fix are written first and shown failing against the old code.

## P1 (target Dec 3, 18:00)
- [x] N0. This spec, committed
- [x] N1. Header, hook, three-step strip with SVG, "More detail" (Req 25)
- [x] N2. Guided demo as an audit case and plain panel subtitles (Req 26)
- [x] N3. Recovery race: names, one-sentence conclusion, readable cost (Req 27)
- [x] N4. Memory panel: legend and "no earlier step" after a resume (Req 28). Failing test first
- [x] N5. Autosave strip after Resume (Req 29). Failing test first
- [x] N6. Fork in plain words, strategies checked against the guest (Req 30)
- [x] N7. Live edit: browser check of the refresh, next question with highlights, plain LiveRequired, which edits matter (Req 31)
- [x] N8. Search the memory over time (Req 32)

## P2 (target Dec 3, 23:00)
- [ ] N9. Recovery time against crash step (Req 34). **Not done; listed as a next step in the README.**
- [ ] N10. Where an edit lives: chunk view (Req 35). **Not done; the cell card (spec 4) shows any chunk's bytes but does not mark an edit's bytes. Next step in the README.**
- [ ] N11. Undo: revert value, go back to before the edit (Req 36). **Not done; next step in the README.**

## P3 (only if time is left, Dec 4, 02:00)
- [ ] N12. Watchdog for a module from a file (Req 37). **Not done; next step in the README, and the Limits say there is none.**

## Added Dec 3 after the priority change (before P2)
- [x] U1. The narrator "What just happened" (Req 48), commit `49275e6`
- [x] U2. Errors in plain words, shown once (Req 49), commit `611c807`
- [x] U3. A short demo for an opened image (Req 50), commit `a9a228e`
- [x] U4. The simple view and the button for the whole page (Req 51)
## Close
- [x] N13. Words check (Req 33.3): look only for CLAIMS about the project against others ("the first", "the only", "nobody", "proof"/"evidence" in a legal sense), in the page and the README; technical uses are left alone and the 82 occurrences are not reviewed one by one; list what was found and changed Done Dec 3 evening: the page's copy and the README were searched for those words and for comparisons with named tools; every hit is a technical use ("the first answer that differs", "only changed chunks are hashed") and none is a claim against others.
- [ ] N14. **Checkpoint C** by Dec 4, 06:00: `npm test`, `check:ui` in both themes, `check:visual`, contrast, `tsc`, `eslint`. Visual baseline re-based once, reason written in `web/tests/visual/README.md`. Whatever is not green is reverted or left on another branch. Report per task: what changed, what was measured, what was not covered. **Status: partly done, see P5 above.**

## Closing review (Dec 3 evening; one commit each, a test that fails before for every P1)
- [x] P0. Attribution restored in `docs/kiro-usage.md` (`2934d3d`)
- [x] P1.1 Refusals of the editor and the search (Req 52) (`e9dd655`)
- [x] P1.2 The demo does what it promises (Req 53) (`944a042`)
- [x] P1.3 Step 4 answers its question, with the background check (Req 54) (`ffa0f1d`)
- [x] P1.4 The narrator after a rename (Req 55.1) (`181e19d`)
- [x] P1.5 The edit dialog's word count (Req 55.2) (`eaa32ae`)
- [x] P1.6 One number format (Req 56) (`b6bbba2`)
- [x] P2.a Input/output buffer on the cell card (spec 4, C10) (`39403c5`)
- [x] P2.b Panels open on arrival in the simple view (Req 53.3) (`2a50e54`)
- [x] P2.c Autosave strip in the simple view (Req 57.1) (`a2b890b`)
- [x] P2.d Coverage: the narrator at every step; short demo from step 9 and after Resume (`d30f3fb`)
- [x] P2.f Search narration and the Demo complete state (Req 55.3, 57.2) (`24771fc`)
- [ ] P2.e Intermittent failures: five runs in a row of each, with the author's Chrome and vite closed. **Not run** (the author asked to stop testing); the two failures stay unexplained
- [x] P3. README and N13 done; tasks and kiro-usage up to date; `docs/devpost-kiro.md` written from kiro-usage (586 words)
- [x] P4. Delivery review, read only (reported, nothing to fix)
- [ ] P5. Checkpoint C. **Partly**: `tsc`, `eslint`, `npm test` (443) and `check:ui` in both themes (51 of 51) ran green on the final code, but with the author's Chrome and vite open; contrast of the new screens is inside `check:ui`. **Not run:** `check:visual` re-base (the baseline is from before the view button), `check:contrast:smalltalk` on its own, the repeated runs (P2.e). See the Checkpoint C entry in `docs/kiro-usage.md`

