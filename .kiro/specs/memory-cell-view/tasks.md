# Implementation Plan: Memory cell view (spec 4)

Provenance: tasks C1 to C4 describe the first version, which was in the working tree before this spec and was **not made by Kiro in this session** (origin not recorded); they are marked done because Kiro ran their tests on Dec 3 (17:45) and they passed. Tasks C5 to C8 are Kiro's.

- [x] C1. `readChunk(branch, step, index)` in the runtime API (Req 39). Test: `memoryMap.test.ts`, "reads a chunk from the selected snapshot and treats implicit chunks as zero bytes" (passed)
- [x] C2. The card under the map: title, non-zero count, hex, readable runs, loading and error states (Req 38, 40) (version 1: first 32 bytes, runs of 4 or more)
- [x] C3. The map as a grid with keyboard movement and `aria-describedby` (Req 41)
- [x] C4. Browser check "memory cell preview shows bytes on hover and keyboard focus" (Req 38, 41, 47.2) (passed)
- [x] C5. 32 bytes around the first readable text or the first changed byte, with their position and the reason (Req 43). Pure functions `readableRuns`, `chooseWindow`, `loadCell` in `ui/cellCard.ts`; tests in `cellCard.test.ts` (fake reader) and `memoryMap.test.ts` (real step 6: a changed chunk without text is read twice and the first changed byte is the first one that differs)
- [x] C6. What lives in the piece: term table rows, state block, config block, or "no known structure" (Req 44). `structuresIn` in `ui/cellCard.ts`; positions from `HeatmapView.layout` (the module's exports and `TERM_TABLE`). Tests: border arithmetic, rows with no gap over chunks 375 to 567, and on the real step 6 the row of "felix" is inside the rows named and the state block holds the agent's top term
- [x] C7. `aria-label` of the cells in English and Spanish, and thousands separators in both (Req 45). `intIn` in `ui/format.ts` (unit tests) and the browser check
- [x] C8. Three-letter words in the readable text (Req 46), with the letters-and-longer-text rule. Real-snapshot test: "man" appears, and no piece without a run of 4 or more shows any text
- [x] C9. Browser check updated for C5 to C8 (chunks 375, 760, 359 and 10, English and Spanish, ENG back to ENG); entry in `docs/kiro-usage.md` saying who made what
- [x] C10. Input/output buffer named, the question shown whole, and two structures in one piece (Req 44.7 and 44.8). `questionIn` and the `io` layout (from `io_ptr` and `io_cap`); tests on the real step 6 and after a rename and one more step; the browser check reads piece 359 and 360 after the rename
