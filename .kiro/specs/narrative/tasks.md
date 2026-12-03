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
- [ ] N9. Recovery time against crash step (Req 34)
- [ ] N10. Where an edit lives: chunk view (Req 35)
- [ ] N11. Undo: revert value, go back to before the edit (Req 36)

## P3 (only if time is left, Dec 4, 02:00)
- [ ] N12. Watchdog for a module from a file (Req 37)

## Added Dec 3 after the priority change (before P2)
- [x] U1. The narrator "What just happened" (Req 48), commit `49275e6`
- [x] U2. Errors in plain words, shown once (Req 49), commit `611c807`
- [x] U3. A short demo for an opened image (Req 50), commit `a9a228e`
- [x] U4. The simple view and the button for the whole page (Req 51)
## Close
- [ ] N13. Words check (Req 33.3): look only for CLAIMS about the project against others ("the first", "the only", "nobody", "proof"/"evidence" in a legal sense), in the page and the README; technical uses are left alone and the 82 occurrences are not reviewed one by one; list what was found and changed
- [ ] N14. **Checkpoint C** by Dec 4, 06:00: `npm test`, `check:ui` in both themes, `check:visual`, contrast, `tsc`, `eslint`. Visual baseline re-based once, reason written in `web/tests/visual/README.md`. Whatever is not green is reverted or left on another branch. Report per task: what changed, what was measured, what was not covered.
