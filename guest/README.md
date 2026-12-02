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

```
0x000000: I/O region (64 KB) - effect requests and responses
0x010000: Config block (256 B) - strategy (0|1), work_factor
0x010100: State block (1 KB) - step, vocab size, top terms, summaries
0x010500: Heap - term table, edge table, summary storage
```

## Exports

- `memory`: 8 MiB linear memory
- `init()`: Initialize agent state
- `step(input_len: u32) -> u32`: Process one segment, return status
- `io_ptr() -> *mut u8`: I/O region base
- `io_cap() -> u32`: I/O region capacity
- `config_ptr() -> *mut u8`: Config block base
- `state_ptr() -> *const u8`: State block base (read-only)

## Status Codes

- `1` (STATUS_EFFECT): LLM effect requested
- `2` (STATUS_DONE): All 12 steps completed
- `3` (STATUS_FAIL): Error

## Protocol

1. Runtime writes config (strategy, work_factor)
2. Runtime calls `init()`
3. Loop:
   - Runtime calls `step(0)` for first step, `step(response_len)` for subsequent
   - Guest returns STATUS_EFFECT with prompt in I/O region
   - Runtime writes LLM response to I/O region
4. Final `step()` returns STATUS_DONE

## I/O Format

**Output (guest → runtime):** Null-terminated UTF-8 prompt string

**Input (runtime → guest):** UTF-8 response string, length passed to `step()`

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

**Memory layout offsets:**
- I/O region: 0x000000 (64 KB)
- Config block: 0x010000 (256 B)
- State block: 0x010100 (1 KB)
- Heap: 0x010500+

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
