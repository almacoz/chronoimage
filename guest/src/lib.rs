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
    _padding: [0; 644],
};

// Config block layout
#[repr(C)]
struct ConfigBlock {
    strategy: u32,      // 0 or 1
    work_factor: u32,   // multiplier for propagation rounds
}

// State block layout (fixed 1024 bytes)
#[repr(C)]
struct StateBlock {
    step: u32,
    vocab_size: u32,
    top_terms: [TermEntry; 10],
    summary_count: u32,
    _padding: [u8; 644], // pad to 1024
}

#[repr(C)]
#[derive(Copy, Clone)]
struct TermEntry {
    term: [u8; 32],
    score: u32,
    _padding: u8,
}

// Term table (open addressing, fixed capacity)
const MAX_TERMS: usize = 8192;
const MAX_EDGES: usize = 16384;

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

struct AgentState {
    step: u32,
    terms: TermTable,
    edges: EdgeTable,
    summaries: [[u8; 256]; 12],
    summary_lens: [usize; 12],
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
pub extern "C" fn init() {
    unsafe {
        AGENT_STATE = AgentState::new();
        update_state_block();
    }
}

#[no_mangle]
pub extern "C" fn step(input_len: u32) -> u32 {
    unsafe {
        let state = &mut AGENT_STATE;
        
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
        process_segment(&mut state.terms, &mut state.edges, segment);
        
        // Run propagation (work factor rounds)
        let config = get_config();
        for _ in 0..config.work_factor {
            propagate_scores(&mut state.terms, &state.edges);
        }
        
        // Generate prompt based on strategy
        let prompt = generate_prompt(state.step, config.strategy);
        let prompt_bytes = prompt.as_bytes();
        
        // Write prompt to I/O buffer
        let io_addr = io_ptr();
        let io_buffer = slice::from_raw_parts_mut(io_addr as *mut u8, 65536);
        let len = core::cmp::min(prompt_bytes.len(), 65536);
        io_buffer[..len].copy_from_slice(&prompt_bytes[..len]);
        
        state.step += 1;
        update_state_block();
        
        ((STATUS_EFFECT as u32) << 24) | (len as u32)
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
                _padding: [0; 644],
            },
        );
    }
}

fn process_segment(terms: &mut TermTable, edges: &mut EdgeTable, text: &[u8]) {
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
        
        // Add term
        let term_idx = add_term(terms, word);
        
        // Add edge
        if let Some(prev_idx) = last_term_idx {
            if prev_idx != term_idx {
                add_edge(edges, prev_idx, term_idx);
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

fn add_term(table: &mut TermTable, word: &[u8]) -> usize {
    // Normalize to lowercase
    let mut normalized = [0u8; 32];
    let len = core::cmp::min(word.len(), 31);
    for i in 0..len {
        normalized[i] = to_lower(word[i]);
    }
    
    // Simple hash
    let mut hash = 0u32;
    for &b in &normalized[..len] {
        hash = hash.wrapping_mul(31).wrapping_add(b as u32);
    }
    
    let mut idx = (hash as usize) % MAX_TERMS;
    
    // Open addressing
    loop {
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
                return idx;
            }
            Some(term) => {
                // Check if same term
                if term.len == len as u8 && &term.text[..len] == &normalized[..len] {
                    term.score += 1;
                    return idx;
                }
                // Collision, try next slot
                idx = (idx + 1) % MAX_TERMS;
            }
        }
    }
}

fn add_edge(table: &mut EdgeTable, from: usize, to: usize) {
    if table.count >= MAX_EDGES {
        return;
    }
    
    // Check for duplicate
    for i in 0..table.count {
        if table.edges[i] == (from as u32, to as u32) {
            return;
        }
    }
    
    table.edges[table.count] = (from as u32, to as u32);
    table.count += 1;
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

fn generate_prompt(step: u32, strategy: u32) -> &'static str {
    if strategy == 0 {
        // Strategy 0: degree-based, analytical style
        match step {
            0 => "Summarize the opening of this Gothic tale in one sentence.",
            1 => "What drives the narrator in one sentence?",
            2 => "Describe the central character's obsession in one sentence.",
            3 => "What terrible event occurs in one sentence?",
            4 => "How does the character respond to horror in one sentence?",
            5 => "What journey begins in one sentence?",
            6 => "Describe a key encounter in one sentence.",
            7 => "What conflict emerges in one sentence?",
            8 => "How does the story escalate in one sentence?",
            9 => "What tragic turn occurs in one sentence?",
            10 => "Describe the climactic confrontation in one sentence.",
            _ => "What is the final outcome in one sentence?",
        }
    } else {
        // Strategy 1: propagated score, thematic style
        match step {
            0 => "What ambition is introduced in one sentence?",
            1 => "What warning appears in one sentence?",
            2 => "Describe the creation in one sentence.",
            3 => "What is the creator's immediate response in one sentence?",
            4 => "How does isolation affect the characters in one sentence?",
            5 => "What plea is made in one sentence?",
            6 => "Describe the moral dilemma in one sentence.",
            7 => "What vengeance is sought in one sentence?",
            8 => "How do consequences unfold in one sentence?",
            9 => "What price is paid in one sentence?",
            10 => "Describe the final pursuit in one sentence.",
            _ => "What is the ultimate fate in one sentence?",
        }
    }
}
