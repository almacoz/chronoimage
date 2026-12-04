# Requirements Document: Memory cell view (spec 4)

## Introduction
In the Memory panel each cell stands for one 4 KiB piece (chunk) of the agent's memory. Spec 4 describes the card that shows what is inside the piece under the pointer or the keyboard focus (`#memory-cell-preview`), and four adjustments to it asked for on Dec 3.

**Provenance, said plainly.** The first version of the card (requirements 38 to 42) was written and working in the working tree before this spec existed, and it was **not made by Kiro in this session** (origin not recorded). Kiro read it, ran its tests (`tsc`, `eslint`, `memoryMap.test.ts`, the `check:ui` scenario "memory cell preview shows bytes on hover and keyboard focus") and wrote this spec from what the code does. Requirements 43 to 46 are the adjustments Kiro implements.

**Out of scope.** Writing to memory from the card (it is read-only). The byte editor of spec 3, task N10. Reading any snapshot other than the one the map shows.

## Glossary
- **Piece (chunk)**: 4,096 bytes of the agent's memory; the map has one cell per piece.
- **Card**: the small panel that appears under the map with the content of one piece.
- **Term table**: the agent's table of words, 48 bytes per row, which starts at byte 1,538,220 (`TERM_TABLE`).

## Requirements

### Requirement 38: The card shows the piece under the pointer or the focus
1. WHEN the pointer enters a cell, or a cell receives the focus, THE page SHALL show the card for that cell after a short delay, and SHALL replace it when another cell is entered.
2. THE card SHALL name the piece and its position: "Chunk {index} · byte {offset}", where the offset is the index times the chunk size.
3. WHILE the bytes are being read THE card SHALL say so; IF they cannot be read THE card SHALL say "Could not read this chunk." and nothing else.
4. A card for a cell of another branch or step SHALL NOT be shown: it is dropped when the branch or the step shown by the map changes.

### Requirement 39: The bytes come from the saved snapshot, exactly
1. THE runtime SHALL provide `readChunk(branch, step, index)` that returns the 4,096 bytes of that piece in the snapshot of that step.
2. A piece that is all zeros (never stored) SHALL be returned as 4,096 zero bytes, not as an error.
3. WHEN the index is not an integer inside the snapshot, or the step has no snapshot, THE runtime SHALL raise `InvalidAction` and change nothing.
4. READING SHALL NOT change the memory, the snapshots or the effect log.

### Requirement 40: What the card says about the content
1. THE card SHALL say how many of the 4,096 bytes are not zero.
2. THE card SHALL show 32 bytes in hexadecimal (see 43).
3. THE card SHALL list the readable text found in the piece with the offset of each run, at most 8 runs, each shortened to 160 characters (see 46).
4. WHEN there is no readable text THE card SHALL say so.

### Requirement 41: The cells are reachable by keyboard
1. THE map SHALL be a grid (`role="grid"`) with rows and cells, `aria-rowcount` and `aria-colcount`, and be reachable with Tab.
2. THE arrow keys SHALL move the focus one cell left, right, up or down; Home SHALL go to the first cell and End to the last; the focus SHALL stay inside the map.
3. THE card of the focused cell SHALL be linked to it with `aria-describedby`, and be announced politely (`aria-live="polite"`).

### Requirement 42: The card does not slow the map
1. THE card SHALL read at most one piece per pause of the pointer: a cell entered and left within the delay SHALL cause no read, and a late answer for an earlier cell SHALL be discarded.

### Requirement 43 (adjustment): 32 bytes where something is
1. INSTEAD of the first 32 bytes of the piece (usually zeros), THE card SHALL show 32 bytes around the first readable text of the piece or, when the piece has no readable text and the step changed it, around the first byte that changed in that step; when neither exists, the first 32 bytes.
2. THE card SHALL give the position of those 32 bytes inside the piece and in the whole memory.
3. WHEN the 32 bytes are not the start of the piece, THE card SHALL say why ("around the first readable text", "around the first byte that changed").
4. THE 32 bytes SHALL begin 8 bytes before that text or byte (so the reader sees what comes just before), moved as needed to stay inside the piece. THE card SHALL read the previous step's bytes only when the piece has no readable text and the step changed it, and SHALL say nothing about a change when those bytes cannot be read.
5. A piece that changed in the step but has readable text is shown around the text, not around the change. This order was chosen by Kiro from the wording "around the first readable text or the changed bytes"; on the real run at step 6 (measured Dec 3), 197 of the 267 changed pieces have readable text and 70 do not, so the "changed byte" case applies to those 70. It is one line to swap (`chooseWindow`).

### Requirement 44 (adjustment): what lives there, when it is known
1. WHEN the piece overlaps the term table, THE card SHALL say that a table of words lives there and give the first and last row that fall in this piece (the rows are `(byte - 1,538,220) / 48`; a row that crosses the border counts for both pieces).
2. WHEN the piece overlaps the agent's state block, or its config block, THE card SHALL name it.
3. WHEN nothing is known about the piece, THE card SHALL say "no known structure" and SHALL NOT guess.
4. THE positions of those structures SHALL come from the agent's own exports and from `TERM_TABLE`, not from numbers typed in the page.
5. THE term table SHALL be named only when the module's own state block confirmed that layout at load (`liveEdit.available`); for a module whose layout is not confirmed the card says nothing about it.
6. WHEN the first row of the piece begins in the previous piece, or the last row ends in the next one, THE card SHALL say so for that row.
7. WHEN the piece overlaps the agent's input/output buffer (`io_ptr` and `io_cap` of the module), THE card SHALL name it ("the question the agent sends to the AI and its answer"). A piece with two structures SHALL name both, in the order they lie in it: piece 359 holds the config block and the start of the buffer, and piece 375 the end of the buffer and the start of the term table (the buffer ends exactly where the table begins, byte 1,538,220).
8. WHEN the piece holds the start of the buffer, THE card SHALL show the whole question the agent wrote at the end of that step: the first `promptBytes` bytes of the buffer, where `promptBytes` is the byte length of the question in the step's own record. THE rest of the buffer (the previous answer, left over) is not the question. WHEN the session does not hold the question of that step (a step before an image, the final step), THE card SHALL show no question.
### Requirement 45 (adjustment): language and numbers
1. EVERY cell SHALL have an `aria-label` in the language of the page (English or Spanish), saying its piece, its byte and its kind.
2. EVERY number in the card and in the labels SHALL use a thousands separator, the same one in both languages (see 4).
3. THE English and Spanish text SHALL leave the page identical after English, Spanish, English.
4. THE separator is the page's one format, `int` in `ui/format.ts`: the English separator and the decimal point in both languages (1,538,220 and 2,047,980 in English and in Spanish). **History:** the first version of this adjustment (commit `4f21696`) wrote the Spanish card with the Spanish separator (1.538.220) through a function of its own; the rest of the page kept the English one, so one screen showed both. The closing review asked for a single criterion and that function was removed. Scope: the card, the cell labels, the map's own label and its legend, and the step counter of the demo's large card.
### Requirement 46 (adjustment): three-letter words
1. THE readable text SHALL accept three-letter words, the agent's minimum word length (`word.len() < 3` in `guest/src/lib.rs`, with letters A to Z only), so that words such as "man" are shown.
2. A run of exactly 3 characters SHALL count only when all 3 are ASCII letters and the piece also has a run of 4 or more printable characters. **Why it is not "any 3 printable characters":** measured on a real snapshot at step 6, 581 of 827 three-character runs were not letters (`9oP`, `I._`, `s<?`), and 64 of the 395 pieces with data (binary edge lists) would have been shown as having readable text. With the rule above, 118 new words appear in 70 pieces and the samples are real words (`man`, `saw`, `and`, `ten`).

### Requirement 47: honesty
1. EVERY number the card shows SHALL be read from the snapshot or computed from it; none is typed in.
2. THE card SHALL be tested in a real browser: hover and keyboard focus.
