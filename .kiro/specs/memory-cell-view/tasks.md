# Implementation Plan: Memory cell view (spec 4)

Provenance: tasks C1 to C4 describe the first version, which was in the working tree before this spec and was **not made by Kiro in this session**; they are marked done because Kiro ran their tests on Dec 3 (17:45) and they passed. Tasks C5 to C8 are Kiro's.

- [x] C1. `readChunk(branch, step, index)` in the runtime API (Req 39). Test: `memoryMap.test.ts`, "reads a chunk from the selected snapshot and treats implicit chunks as zero bytes" (passed)
- [x] C2. The card under the map: title, non-zero count, hex, readable runs, loading and error states (Req 38, 40) (version 1: first 32 bytes, runs of 4 or more)
- [x] C3. The map as a grid with keyboard movement and `aria-describedby` (Req 41)
- [x] C4. Browser check "memory cell preview shows bytes on hover and keyboard focus" (Req 38, 41, 47.2) (passed)
- [ ] C5. 32 bytes around the first readable text or the first changed byte, with their position and the reason (Req 43). Pure function with tests
- [ ] C6. What lives in the piece: term table rows, state block, config block, or "no known structure" (Req 44). Positions from `TERM_TABLE` and the agent's exports. Pure function with tests
- [ ] C7. `aria-label` of the cells in English and Spanish, and thousands separators in both (Req 45)
- [ ] C8. Three-letter words in the readable text (Req 46). Test with "man" from a real snapshot
- [ ] C9. Update the browser check for C5 to C8; entry in `docs/kiro-usage.md` saying who made what
