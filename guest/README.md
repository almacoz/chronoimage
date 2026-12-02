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
    score: u32,                 // Integer score
    _pad: u32,                  // Alignment (struct size 40)
}
```

Full field offsets (bytes from `state_ptr()`): step 0, vocab_size 4, top_terms 8–407, summary_count 408, tokens_processed 412, new_terms_inserted 416, table_probes 420, edges_updated 424, propagation_rounds 428, stopword_drops 432, table_full_drops 436, edge_table_full_drops 440, padding to 1,056.

## Capacities

- **MAX_TERMS:** 16,384 (2× final vocab of 6,827)
- **MAX_EDGES:** 65,536 (2× measured peak ~27K, rounded to power of 2)
- **MAX_SUMMARIES:** 128
- **TERM_SIZE:** 32 bytes
- **TermEntry:** 40 bytes (#[repr(C)], explicit padding)

Edge table is fixed-capacity. If full, `add_edge()` returns false and increments `edge_table_full_drops` counter. With MAX_EDGES=65536, no drops occur during the 12-step run.

## Work

Per step:
1. Tokenize segment (3-31 char words, lowercase, skip punct)
2. Update term table (open addressing, frequency + degree)
3. Build co-occurrence edges
4. Run `work_factor` rounds of score propagation
5. Generate prompt (strategy-dependent)

## Strategies

- **Strategy 0**: Degree-based ranking, analytical prompts
- **Strategy 1**: Propagated score ranking, thematic prompts

## Corpus

12 segments from "Frankenstein; or, The Modern Prometheus" (1831 edition), ~35 KB each, compiled in at build time.
