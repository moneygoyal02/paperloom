//! A memory allocator that counts, and that refuses to go beyond a limit set for the task.
//!
//! WebAssembly memory can only grow. Without a limit of its own an engine instance would take
//! whatever the browser gives it, and on a small device the browser's answer to "too much" can be
//! the end of the whole tab. With a limit, a task that needs more than it was granted fails by
//! itself, early and in a way the page can report.
//!
//! When an allocation is refused, or the platform has no more memory, the hook is called with the
//! sizes involved. Rust then stops the program, which in a browser ends the worker's current call.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

static USED: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
static LIMIT: AtomicUsize = AtomicUsize::new(usize::MAX);
static HOOK: AtomicUsize = AtomicUsize::new(0);

/// Called with (bytes asked for, bytes in use, limit) when memory runs out. Must not allocate.
pub type OutOfMemoryHook = fn(usize, usize, usize);

pub struct LimitedAllocator;

impl LimitedAllocator {
    fn claim(size: usize) -> bool {
        let used = USED.fetch_add(size, Ordering::Relaxed) + size;
        if used > LIMIT.load(Ordering::Relaxed) {
            USED.fetch_sub(size, Ordering::Relaxed);
            Self::refuse(size);
            return false;
        }
        PEAK.fetch_max(used, Ordering::Relaxed);
        true
    }

    fn refuse(size: usize) {
        let hook = HOOK.load(Ordering::Relaxed);
        if hook != 0 {
            // SAFETY: the only value ever stored is a valid `OutOfMemoryHook`.
            let hook: OutOfMemoryHook = unsafe { std::mem::transmute(hook) };
            hook(size, USED.load(Ordering::Relaxed), LIMIT.load(Ordering::Relaxed));
        }
    }
}

/// A list of everything that is held, for looking into fragmentation: which blocks stay where
/// between two files of a job. Only in a build that asks for it (feature "trace-alloc").
#[cfg(feature = "trace-alloc")]
mod trace {
    use std::sync::atomic::{AtomicUsize, Ordering};

    const SLOTS: usize = 1 << 17;
    const GONE: usize = 1;
    static ADDRESSES: [AtomicUsize; SLOTS] = [const { AtomicUsize::new(0) }; SLOTS];
    static SIZES: [AtomicUsize; SLOTS] = [const { AtomicUsize::new(0) }; SLOTS];

    fn start(address: usize) -> usize {
        (address >> 3).wrapping_mul(0x9E37_79B1) % SLOTS
    }

    pub fn taken(address: usize, size: usize) {
        let mut slot = start(address);
        for _ in 0..SLOTS {
            let held = ADDRESSES[slot].load(Ordering::Relaxed);
            if held == 0 || held == GONE {
                ADDRESSES[slot].store(address, Ordering::Relaxed);
                SIZES[slot].store(size, Ordering::Relaxed);
                return;
            }
            slot = (slot + 1) % SLOTS;
        }
    }

    pub fn given_back(address: usize) {
        let mut slot = start(address);
        for _ in 0..SLOTS {
            let held = ADDRESSES[slot].load(Ordering::Relaxed);
            if held == address {
                ADDRESSES[slot].store(GONE, Ordering::Relaxed);
                return;
            }
            if held == 0 {
                return;
            }
            slot = (slot + 1) % SLOTS;
        }
    }

    /// Up to `most` blocks that are held, as (address, size), in the order of their addresses.
    pub fn held(most: usize) -> Vec<(usize, usize)> {
        let mut blocks = Vec::with_capacity(most);
        for slot in 0..SLOTS {
            let address = ADDRESSES[slot].load(Ordering::Relaxed);
            if address > GONE && blocks.len() < most {
                blocks.push((address, SIZES[slot].load(Ordering::Relaxed)));
            }
        }
        blocks.sort_unstable();
        blocks
    }
}

/// Everything that is held right now, as (address, size). See the feature "trace-alloc".
#[cfg(feature = "trace-alloc")]
pub fn held_blocks(most: usize) -> Vec<(usize, usize)> {
    trace::held(most)
}

#[cfg(feature = "trace-alloc")]
fn note_taken(pointer: *mut u8, size: usize) {
    if !pointer.is_null() {
        trace::taken(pointer as usize, size);
    }
}

#[cfg(not(feature = "trace-alloc"))]
#[inline(always)]
fn note_taken(_pointer: *mut u8, _size: usize) {}

#[cfg(feature = "trace-alloc")]
fn note_given_back(pointer: *mut u8) {
    trace::given_back(pointer as usize);
}

#[cfg(not(feature = "trace-alloc"))]
#[inline(always)]
fn note_given_back(_pointer: *mut u8) {}

// SAFETY: every request is passed on to the system allocator unchanged; this type only counts.
unsafe impl GlobalAlloc for LimitedAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if !Self::claim(layout.size()) {
            return std::ptr::null_mut();
        }
        let pointer = System.alloc(layout);
        if pointer.is_null() {
            USED.fetch_sub(layout.size(), Ordering::Relaxed);
            Self::refuse(layout.size());
        }
        note_taken(pointer, layout.size());
        pointer
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        if !Self::claim(layout.size()) {
            return std::ptr::null_mut();
        }
        let pointer = System.alloc_zeroed(layout);
        if pointer.is_null() {
            USED.fetch_sub(layout.size(), Ordering::Relaxed);
            Self::refuse(layout.size());
        }
        note_taken(pointer, layout.size());
        pointer
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        note_given_back(pointer);
        System.dealloc(pointer, layout);
        USED.fetch_sub(layout.size(), Ordering::Relaxed);
    }

    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let old_size = layout.size();
        if new_size > old_size && !Self::claim(new_size - old_size) {
            return std::ptr::null_mut();
        }
        let moved = System.realloc(pointer, layout, new_size);
        if !moved.is_null() {
            note_given_back(pointer);
            note_taken(moved, new_size);
        }
        if moved.is_null() {
            if new_size > old_size {
                USED.fetch_sub(new_size - old_size, Ordering::Relaxed);
                Self::refuse(new_size - old_size);
            }
            return moved;
        }
        if new_size < old_size {
            USED.fetch_sub(old_size - new_size, Ordering::Relaxed);
        }
        moved
    }
}

#[global_allocator]
static ALLOCATOR: LimitedAllocator = LimitedAllocator;

/// The most the engine may hold from now on. `None` removes the limit.
pub fn set_limit(bytes: Option<usize>) {
    LIMIT.store(bytes.unwrap_or(usize::MAX), Ordering::Relaxed);
}

pub fn limit() -> Option<usize> {
    match LIMIT.load(Ordering::Relaxed) {
        usize::MAX => None,
        bytes => Some(bytes),
    }
}

pub fn used() -> usize {
    USED.load(Ordering::Relaxed)
}

/// The highest value `used` has had since the last `reset_peak`.
pub fn peak() -> usize {
    PEAK.load(Ordering::Relaxed)
}

pub fn reset_peak() {
    PEAK.store(USED.load(Ordering::Relaxed), Ordering::Relaxed);
}

pub fn set_out_of_memory_hook(hook: Option<OutOfMemoryHook>) {
    HOOK.store(hook.map(|hook| hook as usize).unwrap_or(0), Ordering::Relaxed);
}
