#![no_std]
#![no_main]

use core::panic::PanicInfo;
use core::slice;

// Status codes (top 8 bits of return value)
const STATUS_EFFECT: u8 = 0;
const STATUS_DONE: u8 = 1;
const STATUS_FAIL: u8 = 2;

// Static allocations (non-zero addresses)
static mut IO_BUFFER: [u8; 64 * 1024] = [0; 64 * 1024];
static mut CONFIG_BLOCK: ConfigBlock = ConfigBlock { strategy: 0, work_factor: 10 };
static mut STATE_BLOCK: StateBlock = StateBlock {
    step: 0,
    vocab_size: 0,
    top_terms: [TermEntry { term: [0; 32], score: 0, degree: 0 }; 10],
    summary_count: 0,
    tokens_processed: 0,
    new_terms_inserted: 0,
    table_probes: 0,
    edges_updated: 0,
    propagation_rounds: 0,
    stopword_drops: 0,
    table_full_drops: 0,
    edge_table_full_drops: 0,
    edge_dedup_full_drops: 0,
    _padding: [0; 608],
};

// Config block layout
#[repr(C)]
struct ConfigBlock {
    strategy: u32,      // 0 or 1
    work_factor: u32,   // multiplier for propagation rounds
}

// State block layout version. Bump when any field of the state block or of
// TermEntry changes meaning or position. v1: original. v2: TermEntry bytes
// 36-39 hold `degree` (was padding); state block offset 444 holds
// edge_dedup_full_drops (was padding); top_terms follow the strategy ranking.
const STATE_LAYOUT_VERSION: u32 = 2;

// Term entry: 40 bytes (8-byte aligned)
#[repr(C)]
#[derive(Copy, Clone)]
struct TermEntry {
    term: [u8; 32],  // 0-31
    score: u32,      // 32-35 propagated score
    degree: u32,     // 36-39 co-occurrence degree (layout v2)
}

// Compile-time assertions
const _: () = assert!(core::mem::size_of::<TermEntry>() == 40);

// State block layout (1056 bytes total)
#[repr(C)]
struct StateBlock {
    step: u32,                      // 0
    vocab_size: u32,                // 4
    top_terms: [TermEntry; 10],     // 8-407 (10 * 40)
    summary_count: u32,             // 408
    tokens_processed: u32,          // 412
    new_terms_inserted: u32,        // 416
    table_probes: u32,              // 420
    edges_updated: u32,             // 424
    propagation_rounds: u32,        // 428
    stopword_drops: u32,            // 432
    table_full_drops: u32,          // 436
    edge_table_full_drops: u32,     // 440
    edge_dedup_full_drops: u32,     // 444 (layout v2)
    _padding: [u8; 608],            // 448-1055 (pad to 1056)
}

const _: () = assert!(core::mem::size_of::<StateBlock>() == 1056);
// Term table (open addressing, fixed capacity)
const MAX_TERMS: usize = 16384;  // 2x final vocab, power of 2
// Edge list and dedup set. Measured: 31,580 unique directed edges after all
// 12 segments (both strategies, any work factor). 2x = 63,160, next power of
// two = 65,536.
const MAX_EDGES: usize = 65536;
const EDGE_SET_CAPACITY: usize = 65536;
const EDGE_SET_BITS: u32 = 16; // log2(EDGE_SET_CAPACITY)
const EDGE_SET_MAX_PROBES: usize = 128;
const _: () = assert!(1usize << EDGE_SET_BITS == EDGE_SET_CAPACITY);
// Edge keys pack two term ids (< MAX_TERMS = 2^14) into 28 bits, plus 1 so
// that 0 can mean "empty slot".
const TERM_ID_BITS: u32 = 14;
const _: () = assert!(MAX_TERMS <= 1usize << TERM_ID_BITS);

struct TermTable {
    entries: [Option<Term>; MAX_TERMS],
    count: usize,
}

#[derive(Copy, Clone)]
struct Term {
    text: [u8; 32],
    len: u8,
    score: i32,
    degree: u32,
}

struct EdgeTable {
    edges: [(u32, u32); MAX_EDGES],
    count: usize,
}

/// Open-addressing set of edge keys (0 = empty), linear probing bounded by
/// EDGE_SET_MAX_PROBES. Insertion never places a key further than the bound
/// from its home slot, so a lookup within the bound is exact.
struct EdgeSet {
    slots: [u32; EDGE_SET_CAPACITY],
    count: usize,
}

enum EdgeInsert {
    Added,
    Duplicate,
    /// No free slot within EDGE_SET_MAX_PROBES; the edge is dropped.
    DedupFull,
    /// The edge list is full; the edge is dropped.
    ListFull,
}

// Global state
static mut AGENT_STATE: AgentState = AgentState::new();

// Last value returned by step(), kept in linear memory so that a restored
// snapshot carries its pending effect (the prompt length is otherwise only
// in the return value, which is not part of memory). NO_RESULT before the
// first step after init().
const NO_RESULT: u32 = 0xFFFF_FFFF;
static mut LAST_RESULT: u32 = NO_RESULT;

struct AgentState {
    step: u32,
    terms: TermTable,
    edges: EdgeTable,
    edge_set: EdgeSet,
    summaries: [[u8; 256]; 12],
    summary_lens: [usize; 12],
    // Per-step work counters (reset each step)
    tokens_processed: u32,
    new_terms_inserted: u32,
    table_probes: u32,
    edges_updated: u32,
    propagation_rounds: u32,
    stopword_drops: u32,
    table_full_drops: u32,
    edge_table_full_drops: u32,
    edge_dedup_full_drops: u32,
}

impl AgentState {
    const fn new() -> Self {
        Self {
            step: 0,
            terms: TermTable {
                entries: [None; MAX_TERMS],
                count: 0,
            },
            edges: EdgeTable {
                edges: [(0, 0); MAX_EDGES],
                count: 0,
            },
            edge_set: EdgeSet {
                slots: [0; EDGE_SET_CAPACITY],
                count: 0,
            },
            summaries: [[0u8; 256]; 12],
            summary_lens: [0; 12],
            tokens_processed: 0,
            new_terms_inserted: 0,
            table_probes: 0,
            edges_updated: 0,
            propagation_rounds: 0,
            stopword_drops: 0,
            table_full_drops: 0,
            edge_table_full_drops: 0,
            edge_dedup_full_drops: 0,
        }
    }
}

// Corpus segments (included at compile time)
const SEGMENTS: [&[u8]; 12] = [
    include_bytes!("../../fixtures/corpus/segment_00.txt"),
    include_bytes!("../../fixtures/corpus/segment_01.txt"),
    include_bytes!("../../fixtures/corpus/segment_02.txt"),
    include_bytes!("../../fixtures/corpus/segment_03.txt"),
    include_bytes!("../../fixtures/corpus/segment_04.txt"),
    include_bytes!("../../fixtures/corpus/segment_05.txt"),
    include_bytes!("../../fixtures/corpus/segment_06.txt"),
    include_bytes!("../../fixtures/corpus/segment_07.txt"),
    include_bytes!("../../fixtures/corpus/segment_08.txt"),
    include_bytes!("../../fixtures/corpus/segment_09.txt"),
    include_bytes!("../../fixtures/corpus/segment_10.txt"),
    include_bytes!("../../fixtures/corpus/segment_11.txt"),
];

// Stopwords (deterministic, static) - 100 common English words
const STOPWORDS: &[&[u8]] = &[
    b"the", b"and", b"was", b"that", b"for", b"with", b"his", b"had",
    b"but", b"not", b"from", b"this", b"they", b"which", b"have", b"been",
    b"were", b"their", b"would", b"when", b"what", b"than", b"upon",
    b"her", b"she", b"him", b"all", b"will", b"there", b"can", b"one",
    b"any", b"said", b"who", b"may", b"them", b"into", b"could", b"more",
    b"these", b"some", b"then", b"its", b"only", b"other", b"such", b"out",
    b"about", b"after", b"also", b"before", b"between", b"both", b"during",
    b"each", b"few", b"how", b"many", b"most", b"much", b"now", b"over",
    b"own", b"same", b"should", b"still", b"such", b"through", b"too", b"under",
    b"very", b"where", b"while", b"why", b"without", b"being", b"did", b"does",
    b"doing", b"down", b"even", b"here", b"just", b"like", b"off", b"once",
    b"see", b"since", b"than", b"those", b"thus", b"way", b"well", b"yet",
    b"you", b"your", b"are", b"has", b"per", b"nor",
];

#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    unsafe { core::arch::wasm32::unreachable() }
}

#[no_mangle]
pub extern "C" fn io_ptr() -> u32 {
    unsafe { core::ptr::addr_of_mut!(IO_BUFFER) as u32 }
}

#[no_mangle]
pub extern "C" fn io_cap() -> u32 {
    unsafe { core::mem::size_of_val(&IO_BUFFER) as u32 }
}

#[no_mangle]
pub extern "C" fn config_ptr() -> u32 {
    unsafe { core::ptr::addr_of_mut!(CONFIG_BLOCK) as u32 }
}

#[no_mangle]
pub extern "C" fn config_cap() -> u32 {
    unsafe { core::mem::size_of_val(&CONFIG_BLOCK) as u32 }
}

#[no_mangle]
pub extern "C" fn state_ptr() -> u32 {
    unsafe { core::ptr::addr_of!(STATE_BLOCK) as u32 }
}

#[no_mangle]
pub extern "C" fn state_cap() -> u32 {
    unsafe { core::mem::size_of_val(&STATE_BLOCK) as u32 }
}

#[no_mangle]
pub extern "C" fn state_layout_version() -> u32 {
    STATE_LAYOUT_VERSION
}

extern "C" {
    // Linker-provided: first address after the stack and all static data.
    static __heap_base: u8;
}

/// End of the stack plus all static data (measured by the linker). The guest
/// never allocates beyond it; memory size minus this value is the headroom.
#[no_mangle]
pub extern "C" fn heap_base() -> u32 {
    unsafe { core::ptr::addr_of!(__heap_base) as u32 }
}

#[no_mangle]
pub extern "C" fn state_entry_size() -> u32 {
    core::mem::size_of::<TermEntry>() as u32
}

#[no_mangle]
pub extern "C" fn state_entry_count() -> u32 {
    10
}

#[no_mangle]
pub extern "C" fn init() {
    unsafe {
        // Zero out the agent state in place (avoid stack overflow)
        core::ptr::write_bytes(
            core::ptr::addr_of_mut!(AGENT_STATE),
            0,
            1
        );
        core::ptr::write_volatile(core::ptr::addr_of_mut!(LAST_RESULT), NO_RESULT);
        update_state_block();
    }
}

/// Value returned by the most recent step() call, or 0xFFFF_FFFF if none
/// since init(). Same encoding as step(): status << 24 | length.
#[no_mangle]
pub extern "C" fn last_result() -> u32 {
    unsafe { core::ptr::read_volatile(core::ptr::addr_of!(LAST_RESULT)) }
}

#[no_mangle]
pub extern "C" fn step(input_len: u32) -> u32 {
    let result = step_inner(input_len);
    unsafe { core::ptr::write_volatile(core::ptr::addr_of_mut!(LAST_RESULT), result) };
    result
}

fn step_inner(input_len: u32) -> u32 {
    unsafe {
        let state = &mut AGENT_STATE;
        
        // Reset per-step counters
        state.tokens_processed = 0;
        state.new_terms_inserted = 0;
        state.table_probes = 0;
        state.edges_updated = 0;
        state.propagation_rounds = 0;
        state.stopword_drops = 0;
        state.table_full_drops = 0;
        state.edge_table_full_drops = 0;
        state.edge_dedup_full_drops = 0;
        
        // If we have input, it's an LLM response - store it
        if input_len > 0 && state.step > 0 {
            let io_addr = io_ptr();
            let input = slice::from_raw_parts(io_addr as *const u8, input_len as usize);
            let summary_idx = (state.step - 1) as usize;
            if summary_idx < 12 {
                let len = core::cmp::min(input.len(), 255);
                state.summaries[summary_idx][..len].copy_from_slice(&input[..len]);
                state.summary_lens[summary_idx] = len;
            }
        }
        
        // Check if done
        if state.step >= 12 {
            update_state_block();
            return ((STATUS_DONE as u32) << 24) | 0;
        }
        
        // Process segment
        let segment = SEGMENTS[state.step as usize];
        process_segment(state, segment);

        // Run propagation: work_factor rounds, the only part of a step whose
        // cost depends on the work factor.
        let config = get_config();
        for _ in 0..config.work_factor {
            propagate_scores(&mut state.terms, &state.edges);
            state.propagation_rounds += 1;
        }

        // Generate prompt from real term state, ranked by the strategy
        let mut prompt_buf = [0u8; 512];
        let prompt_len = generate_prompt_from_terms(&state.terms, config.strategy, &mut prompt_buf);
        
        // Write prompt to I/O buffer
        let io_addr = io_ptr();
        let io_buffer = slice::from_raw_parts_mut(io_addr as *mut u8, 65536);
        io_buffer[..prompt_len].copy_from_slice(&prompt_buf[..prompt_len]);
        
        state.step += 1;
        update_state_block();
        
        ((STATUS_EFFECT as u32) << 24) | (prompt_len as u32)
    }
}

fn get_config() -> ConfigBlock {
    unsafe {
        let ptr = config_ptr() as *const ConfigBlock;
        let strategy = core::ptr::read_volatile(&(*ptr).strategy);
        let work_factor = core::ptr::read_volatile(&(*ptr).work_factor);
        ConfigBlock {
            strategy: if strategy > 1 { 0 } else { strategy },
            work_factor: if work_factor == 0 { 10 } else { work_factor },
        }
    }
}

fn update_state_block() {
    unsafe {
        let state = &AGENT_STATE;
        let block_ptr = state_ptr() as *mut StateBlock;
        
        // Top 10 terms, same ranking as the prompt (strategy-dependent)
        let mut top_terms = [TermEntry {
            term: [0; 32],
            score: 0,
            degree: 0,
        }; 10];

        let (ranked, ranked_count) = top_ten(&state.terms, get_config().strategy);
        for i in 0..ranked_count {
            if let Some(term) = &state.terms.entries[ranked[i]] {
                top_terms[i].term[..term.len as usize].copy_from_slice(&term.text[..term.len as usize]);
                top_terms[i].score = term.score as u32;
                top_terms[i].degree = term.degree;
            }
        }
        
        let summary_count = state.summary_lens.iter().filter(|&&len| len > 0).count() as u32;
        
        core::ptr::write_volatile(
            block_ptr,
            StateBlock {
                step: state.step,
                vocab_size: state.terms.count as u32,
                top_terms,
                summary_count,
                tokens_processed: state.tokens_processed,
                new_terms_inserted: state.new_terms_inserted,
                table_probes: state.table_probes,
                edges_updated: state.edges_updated,
                propagation_rounds: state.propagation_rounds,
                stopword_drops: state.stopword_drops,
                table_full_drops: state.table_full_drops,
                edge_table_full_drops: state.edge_table_full_drops,
                edge_dedup_full_drops: state.edge_dedup_full_drops,
                _padding: [0; 608],
            },
        );
    }
}

/// Ranking key per strategy. Strategy 0: co-occurrence degree. Strategy 1:
/// propagated score. Integer only.
fn rank_key(term: &Term, strategy: u32) -> i64 {
    if strategy == 0 { term.degree as i64 } else { term.score as i64 }
}

/// Top 10 term ids over ALL terms: key descending, then term id (slot index)
/// ascending. Deterministic, integer only, O(terms x 10).
fn top_ten(terms: &TermTable, strategy: u32) -> ([usize; 10], usize) {
    let mut ids = [0usize; 10];
    let mut keys = [0i64; 10];
    let mut count = 0usize;
    for (id, entry) in terms.entries.iter().enumerate() {
        let term = match entry {
            Some(term) => term,
            None => continue,
        };
        let key = rank_key(term, strategy);
        // Ids arrive in ascending order, so on equal keys the earlier id
        // already ranks higher: a newcomer must be strictly better.
        if count == 10 && key <= keys[9] {
            continue;
        }
        let mut pos = if count < 10 { count } else { 9 };
        while pos > 0 && key > keys[pos - 1] {
            if pos < 10 {
                ids[pos] = ids[pos - 1];
                keys[pos] = keys[pos - 1];
            }
            pos -= 1;
        }
        ids[pos] = id;
        keys[pos] = key;
        if count < 10 {
            count += 1;
        }
    }
    (ids, count)
}

fn process_segment(state: &mut AgentState, text: &[u8]) {
    let mut last_term_idx: Option<usize> = None;
    let mut i = 0;

    while i < text.len() {
        // Skip whitespace and punctuation
        while i < text.len() && !is_alpha(text[i]) {
            i += 1;
        }
        if i >= text.len() {
            break;
        }

        // Extract word
        let start = i;
        while i < text.len() && is_alpha(text[i]) {
            i += 1;
        }
        let word = &text[start..i];
        if word.len() < 3 || word.len() > 31 {
            continue;
        }
        state.tokens_processed += 1;

        // Add term
        let (term_idx, is_new, is_stopword, table_full) = add_term(&mut state.terms, word, &mut state.table_probes);
        if is_stopword {
            state.stopword_drops += 1;
            continue;
        }
        if table_full {
            state.table_full_drops += 1;
            continue;
        }
        if is_new {
            state.new_terms_inserted += 1;
        }

        // Add directed co-occurrence edge (previous term -> this term)
        if let Some(prev_idx) = last_term_idx {
            if prev_idx != term_idx {
                match add_edge(&mut state.edges, &mut state.edge_set, prev_idx, term_idx) {
                    EdgeInsert::Added => state.edges_updated += 1,
                    EdgeInsert::Duplicate => {}
                    EdgeInsert::DedupFull => state.edge_dedup_full_drops += 1,
                    EdgeInsert::ListFull => state.edge_table_full_drops += 1,
                }
            }
        }

        last_term_idx = Some(term_idx);
    }
}

fn is_alpha(byte: u8) -> bool {
    (byte >= b'a' && byte <= b'z') || (byte >= b'A' && byte <= b'Z')
}

fn to_lower(byte: u8) -> u8 {
    if byte >= b'A' && byte <= b'Z' {
        byte + 32
    } else {
        byte
    }
}

fn add_term(table: &mut TermTable, word: &[u8], table_probes: &mut u32) -> (usize, bool, bool, bool) {
    // Returns (idx, is_new, is_stopword, table_full)
    // Normalize to lowercase
    let mut normalized = [0u8; 32];
    let len = core::cmp::min(word.len(), 31);
    for i in 0..len {
        normalized[i] = to_lower(word[i]);
    }
    
    // Check stopwords
    for &stopword in STOPWORDS {
        if &normalized[..len] == stopword {
            return (0, false, true, false); // stopword
        }
    }
    
    // Simple hash
    let mut hash = 0u32;
    for &b in &normalized[..len] {
        hash = hash.wrapping_mul(31).wrapping_add(b as u32);
    }
    
    let start_idx = (hash as usize) % MAX_TERMS;
    let mut idx = start_idx;
    let mut probes = 0;
    
    // Open addressing, bounded by table capacity
    loop {
        *table_probes += 1;
        probes += 1;
        
        if probes > MAX_TERMS {
            // Table full
            return (0, false, false, true); // table_full
        }
        
        match &mut table.entries[idx] {
            None => {
                // Insert new term
                table.entries[idx] = Some(Term {
                    text: normalized,
                    len: len as u8,
                    score: 1,
                    degree: 0,
                });
                table.count += 1;
                return (idx, true, false, false);
            }
            Some(term) => {
                // Check if same term
                if term.len == len as u8 && &term.text[..len] == &normalized[..len] {
                    term.score += 1;
                    return (idx, false, false, false);
                }
                // Collision, try next slot
                idx = (idx + 1) % MAX_TERMS;
            }
        }
    }
}

/// Fibonacci hashing of the packed (from, to) key: deterministic, no float.
fn edge_home_slot(key: u32) -> usize {
    (key.wrapping_mul(0x9E37_79B1) >> (32 - EDGE_SET_BITS)) as usize
}

fn add_edge(list: &mut EdgeTable, set: &mut EdgeSet, from: usize, to: usize) -> EdgeInsert {
    // Term ids are slot indices < MAX_TERMS (2^14); +1 keeps 0 free for "empty".
    let key = (((from as u32) << TERM_ID_BITS) | (to as u32)) + 1;
    let home = edge_home_slot(key);
    for probe in 0..EDGE_SET_MAX_PROBES {
        let slot = (home + probe) & (EDGE_SET_CAPACITY - 1);
        let current = set.slots[slot];
        if current == key {
            return EdgeInsert::Duplicate;
        }
        if current == 0 {
            if list.count >= MAX_EDGES {
                return EdgeInsert::ListFull;
            }
            set.slots[slot] = key;
            set.count += 1;
            list.edges[list.count] = (from as u32, to as u32);
            list.count += 1;
            return EdgeInsert::Added;
        }
    }
    EdgeInsert::DedupFull
}

/// One propagation round: recompute every degree from the edge list, then
/// score += degree / 10. Cost is O(MAX_TERMS + edges) per round, so a step
/// costs a fixed base plus work_factor rounds. Integer only; saturating so a
/// very large work factor cannot wrap the ranking.
fn propagate_scores(terms: &mut TermTable, edges: &EdgeTable) {
    for entry in terms.entries.iter_mut() {
        if let Some(term) = entry {
            term.degree = 0;
        }
    }

    for i in 0..edges.count {
        let (from, to) = edges.edges[i];
        if let Some(term) = &mut terms.entries[from as usize] {
            term.degree += 1;
        }
        if let Some(term) = &mut terms.entries[to as usize] {
            term.degree += 1;
        }
    }

    for entry in terms.entries.iter_mut() {
        if let Some(term) = entry {
            term.score = term.score.saturating_add((term.degree / 10) as i32);
        }
    }
}

fn generate_prompt_from_terms(terms: &TermTable, strategy: u32, buf: &mut [u8]) -> usize {
    let (ranked, ranked_count) = top_ten(terms, strategy);

    // Build prompt with top terms
    let prefix: &[u8] = if strategy == 0 {
        b"Segment analysis. Key terms: "
    } else {
        b"Thematic focus. Central concepts: "
    };

    let mut pos = 0;
    for &b in prefix {
        if pos < buf.len() {
            buf[pos] = b;
            pos += 1;
        }
    }

    for i in 0..ranked_count {
        if let Some(term) = &terms.entries[ranked[i]] {
            if i > 0 && pos + 1 < buf.len() {
                buf[pos] = b',';
                buf[pos + 1] = b' ';
                pos += 2;
            }
            for j in 0..term.len as usize {
                if pos < buf.len() {
                    buf[pos] = term.text[j];
                    pos += 1;
                }
            }
        }
    }

    // Add instruction
    let suffix = b". Describe theme in max 25 words.";
    for &b in suffix {
        if pos < buf.len() {
            buf[pos] = b;
            pos += 1;
        }
    }
    pos
}
