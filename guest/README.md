# Guest Agent (Rust no_std)

WebAssembly agent that processes Frankenstein text in 12 steps.

## Build

```bash
cargo build --release --target wasm32-unknown-unknown
```

Output: `target/wasm32-unknown-unknown/release/guest.wasm`

## Architecture

- **no_std**: No standard library, no host imports
- **Memory**: Fixed 8 MiB (128 pages), growth disabled
- **State**: Term table (open addressing), edge table, summaries
- **Arithmetic**: Integer-only (no floating point)

## Memory Layout

All regions are `static` allocations; the linker chooses their addresses, so
the host must ask for them (`io_ptr()`, `config_ptr()`, `state_ptr()`) and
never assume offsets. All of them are non-zero and inside the 8 MiB memory;
`web/smoke-guest.mjs` checks that they do not overlap.

- I/O region: 64 KiB, effect requests (out) and responses (in)
- Config block: 8 bytes, `strategy: u32` (0 or 1), `work_factor: u32`
- State block: 1,056 bytes (layout below)
- Agent state: term table, edge table, summaries
- `LAST_RESULT`: the last value returned by `step()`

## Exports

- `memory`: 8 MiB linear memory (initial = maximum, no growth)
- `init()`: reset agent state; `last_result()` becomes `0xFFFF_FFFF`
- `step(input_len: u32) -> u32`: run one step; returns `status << 24 | length`
- `last_result() -> u32`: value returned by the most recent `step()`, read from linear memory, or `0xFFFF_FFFF` if none since `init()`. It exists so a restored snapshot carries its pending effect: the prompt length is otherwise only in `step()`'s return value, which is not part of memory.
- `io_ptr()`, `io_cap()`: I/O region base and capacity
- `config_ptr()`, `config_cap()`: config block base and size
- `state_ptr()`, `state_cap()`: state block base and size (read-only for the host)
- `state_entry_size()`, `state_entry_count()`: `TermEntry` size (40) and count (10)
- `state_layout_version() -> u32`: state block layout version (currently 2); hosts must check it
- `heap_base() -> u32`: linker-measured end of stack plus static data; `8 MiB - heap_base()` is the headroom

## Status Codes (top 8 bits of the `step()` result)

- `0` (STATUS_EFFECT): LLM effect requested; low 24 bits = prompt length in bytes
- `1` (STATUS_DONE): all 12 segments processed
- `2` (STATUS_FAIL): error

## Protocol

1. Runtime writes the config block (strategy, work_factor)
2. Runtime calls `init()`
3. Runtime calls `step(0)`; the guest processes segment 0 and returns STATUS_EFFECT with the prompt in the I/O region
4. Runtime fulfils the effect, writes the response into the I/O region and calls `step(response_len)`; the guest stores the response and processes the next segment
5. After the 12th response, `step()` returns STATUS_DONE

Every return from `step()` is a safepoint: nothing is held outside linear memory.

## I/O Format

**Output (guest → runtime):** UTF-8 prompt, exactly `length` bytes from `io_ptr()`. Not NUL-terminated; never scan for NUL.

**Input (runtime → guest):** UTF-8 response at `io_ptr()`, byte length passed to `step()`. At most `io_cap()` bytes; the guest keeps the first 255 bytes of each summary.

## State Block Layout

```rust
struct StateBlock {
    step: u32,                    // Current step (0-12)
    vocab_size: u32,              // Unique terms
    top_terms: [TermEntry; 10],   // Top 10 by score
    summary_count: u32,           // Summaries received
}

#[repr(C)]
struct TermEntry {              // 40 bytes
    term: [u8; 32],             // UTF-8 term (null-padded)
    score: u32,                 // propagated score
    degree: u32,                // co-occurrence degree (layout v2; was padding in v1)
}
```

Full field offsets (bytes from `state_ptr()`, layout v2): step 0, vocab_size 4, top_terms 8–407, summary_count 408, tokens_processed 412, new_terms_inserted 416, table_probes 420, edges_updated 424, propagation_rounds 428, stopword_drops 432, table_full_drops 436, edge_table_full_drops 440, edge_dedup_full_drops 444, padding to 1,056.

`top_terms` uses the same ranking as the prompt: strategy 0 by degree, strategy 1 by propagated score, ties broken by term id (table slot) ascending, over all terms.

Layout history: v1 had padding at TermEntry bytes 36–39 and at state offset 444; v2 fills them with `degree` and `edge_dedup_full_drops`. No other offset moved.

## Capacities

- **MAX_TERMS:** 16,384 (2× final vocab of 6,827)
- **MAX_EDGES:** 65,536 edge list entries; measured 31,580 unique directed edges after 12 segments (2× = 63,160, next power of two)
- **EDGE_SET_CAPACITY:** 65,536 slots (256 KiB) for duplicate detection, same sizing; probing bounded at 128 slots
- **MAX_SUMMARIES:** 128
- **TERM_SIZE:** 32 bytes
- **TermEntry:** 40 bytes (#[repr(C)], explicit padding)

Duplicate edges are detected with a fixed-capacity open-addressing set keyed by the packed `(from, to)` term-id pair (Fibonacci hash, linear probing, at most 128 probes), so adding an edge is O(1) instead of a scan of every stored edge. If no free slot is found within the bound the edge is dropped and `edge_dedup_full_drops` is incremented; if the edge list is full, `edge_table_full_drops`. Both stay 0 for the 12-step run (checked by `npm run smoke:guest`).

Static footprint (stack + all static data) is measured by the linker and printed by the smoke test: 3,115,312 bytes, leaving 5,273,296 bytes (5.03 MiB) of the 8 MiB unused.

## Work

Per step:
1. Tokenize segment (3-31 char words, lowercase, skip punct, drop stopwords)
2. Update term table (open addressing, frequency)
3. Add directed co-occurrence edges (O(1) duplicate check)
4. Run `work_factor` rounds of propagation: each round recomputes every degree from the edge list and adds `degree / 10` to the score (saturating). This is the only part whose cost depends on `work_factor`.
5. Rank all terms (strategy-dependent) and generate the prompt from the top 10

## Strategies

- **Strategy 0**: ranks by co-occurrence degree; prompt starts "Segment analysis. Key terms:"
- **Strategy 1**: ranks by propagated score; prompt starts "Thematic focus. Central concepts:"

Measured at work factor 10 with the smoke test responses: the top-10 lists differ (terms or order) on 12 of 12 steps, and the top-10 term sets differ on 10 of 12.

## Corpus

12 segments from "Frankenstein; or, The Modern Prometheus" (1831 edition), ~35 KB each, compiled in at build time.
