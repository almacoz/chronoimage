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
    top_terms: [TermEntry { term: [0; 32], score: 0, _padding: 0 }; 10],
    summary_count: 0,
    tokens_processed: 0,
    new_terms_inserted: 0,
    table_probes: 0,
    edges_updated: 0,
    propagation_rounds: 0,
    stopword_drops: 0,
    table_full_drops: 0,
    edge_table_full_drops: 0,
    _padding: [0; 612],
};

// Config block layout
#[repr(C)]
struct ConfigBlock {
    strategy: u32,      // 0 or 1
    work_factor: u32,   // multiplier for propagation rounds
}

// Term entry: 40 bytes (8-byte aligned)
#[repr(C)]
#[derive(Copy, Clone)]
struct TermEntry {
    term: [u8; 32],  // 0-31
    score: u32,      // 32-35
    _padding: u32,   // 36-39 (pad to 8-byte alignment)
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
    _padding: [u8; 612],            // 444-1055 (pad to 1056)
}

const _: () = assert!(core::mem::size_of::<StateBlock>() == 1056);
// Term table (open addressing, fixed capacity)
const MAX_TERMS: usize = 16384;  // 2x final vocab, power of 2
const MAX_EDGES: usize = 65536;  // Measured max ~27K, 2x = 54K, rounded to 64K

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
        
        process_segment(&mut state.terms, &mut state.edges, segment, 
                       &mut state.tokens_processed, &mut state.new_terms_inserted,
                       &mut state.table_probes, &mut state.edges_updated,
                       &mut state.stopword_drops, &mut state.table_full_drops, &mut state.edge_table_full_drops);
        
        // Run propagation (work factor rounds)
        let config = get_config();
        for _ in 0..config.work_factor {
            propagate_scores(&mut state.terms, &state.edges);
            state.propagation_rounds += 1;
        }
        
        // Generate prompt from real term state
        let mut prompt_buf = [0u8; 512];
        let prompt_len = generate_prompt_from_terms(state.step, &state.terms, config.strategy, &mut prompt_buf);
        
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
        
        // Get top 10 terms
        let mut top_terms = [TermEntry {
            term: [0; 32],
            score: 0,
            _padding: 0,
        }; 10];
        
        let mut scored_terms: [(i32, usize); 256] = [(0, 0); 256];
        let mut scored_count = 0;
        
        for (idx, entry) in state.terms.entries.iter().enumerate() {
            if let Some(term) = entry {
                if scored_count < 256 {
                    scored_terms[scored_count] = (term.score, idx);
                    scored_count += 1;
                }
            }
        }
        
        // Sort by score (bubble sort for no_std)
        for i in 0..scored_count {
            for j in i+1..scored_count {
                if scored_terms[j].0 > scored_terms[i].0 {
                    let tmp = scored_terms[i];
                    scored_terms[i] = scored_terms[j];
                    scored_terms[j] = tmp;
                }
            }
        }
        
        for i in 0..core::cmp::min(10, scored_count) {
            let term_idx = scored_terms[i].1;
            if let Some(term) = &state.terms.entries[term_idx] {
                top_terms[i].term[..term.len as usize].copy_from_slice(&term.text[..term.len as usize]);
                top_terms[i].score = term.score as u32;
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
                _padding: [0; 612],
            },
        );
    }
}

fn process_segment(terms: &mut TermTable, edges: &mut EdgeTable, text: &[u8],
                  tokens_processed: &mut u32, new_terms_inserted: &mut u32,
                  table_probes: &mut u32, edges_updated: &mut u32, 
                  stopword_drops: &mut u32, table_full_drops: &mut u32, edge_table_full_drops: &mut u32) {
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
        
        *tokens_processed += 1;
        
        // Add term
        let (term_idx, is_new, is_stopword, table_full) = add_term(terms, word, table_probes);
        if is_stopword {
            *stopword_drops += 1;
            continue;
        }
        if table_full {
            *table_full_drops += 1;
            continue;
        }
        if is_new {
            *new_terms_inserted += 1;
        }
        
        // Add edge
        if let Some(prev_idx) = last_term_idx {
            if prev_idx != term_idx {
                let (updated, was_full) = add_edge(edges, prev_idx, term_idx);
                if updated {
                    *edges_updated += 1;
                } else if was_full {
                    *edge_table_full_drops += 1;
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

fn add_edge(table: &mut EdgeTable, from: usize, to: usize) -> (bool, bool) {
    // Returns (success, was_full)
    if table.count >= MAX_EDGES {
        return (false, true);
    }
    
    // Check for duplicate
    for i in 0..table.count {
        if table.edges[i] == (from as u32, to as u32) {
            return (false, false); // Duplicate, not full
        }
    }
    
    table.edges[table.count] = (from as u32, to as u32);
    table.count += 1;
    (true, false)
}

fn propagate_scores(terms: &mut TermTable, edges: &EdgeTable) {
    // Count degrees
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
    
    // Simple score propagation: score += degree / 10
    for entry in terms.entries.iter_mut() {
        if let Some(term) = entry {
            term.score += (term.degree as i32) / 10;
        }
    }
}

fn generate_prompt_from_terms(step: u32, terms: &TermTable, strategy: u32, buf: &mut [u8]) -> usize {
    // Get top 10 non-stopword terms
    let mut scored_terms: [(i32, usize); 256] = [(0, 0); 256];
    let mut scored_count = 0;
    
    for (idx, entry) in terms.entries.iter().enumerate() {
        if let Some(term) = entry {
            if scored_count < 256 {
                scored_terms[scored_count] = (term.score, idx);
                scored_count += 1;
            }
        }
    }
    
    // Sort by score (bubble sort for no_std)
    for i in 0..scored_count {
        for j in i+1..scored_count {
            if scored_terms[j].0 > scored_terms[i].0 {
                let tmp = scored_terms[i];
                scored_terms[i] = scored_terms[j];
                scored_terms[j] = tmp;
            }
        }
    }
    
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
    
    // Add up to 10 top terms
    let mut added = 0;
    for i in 0..core::cmp::min(10, scored_count) {
        if added >= 10 {
            break;
        }
        
        let term_idx = scored_terms[i].1;
        if let Some(term) = &terms.entries[term_idx] {
            if added > 0 && pos < buf.len() {
                buf[pos] = b',';
                pos += 1;
                if pos < buf.len() {
                    buf[pos] = b' ';
                    pos += 1;
                }
            }
            
            for j in 0..term.len as usize {
                if pos < buf.len() {
                    buf[pos] = term.text[j];
                    pos += 1;
                }
            }
            added += 1;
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
