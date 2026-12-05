//! A memory allocator that counts, and that refuses to go beyond a limit set for the task.
//!
//! The same guard the engine's own modules have (local-engine/crates/core/src/alloc.rs), written
//! out here because this module shares nothing with them but the compiler. WebAssembly memory can
//! only grow, and the converter takes a great deal of it: a slide takes megabytes, a sheet tens
//! of kilobytes a cell. Without a limit of its own the module would take whatever the browser
//! gives it, and on a small device the browser's answer to "too much" can be the end of the whole
//! tab. With a limit, a document that needs more than the task was granted fails by itself, in a
//! way the page can report.
//!
//! When an allocation is refused, or the platform has no more memory, the hook is called with the
//! sizes involved. Rust then stops the program, which in a browser ends the worker's current call.
//!
//! It also gives the sign of life. A conversion is one call that can take a minute and more, and
//! nothing inside it knows about the page that waits; but it never stops asking for memory. So
//! every few megabytes that were asked for, a second hook is called, and the worker can tell the
//! page that the work goes on - which is how a document that takes long is told from a converter
//! that hangs.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

static USED: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
static LIMIT: AtomicUsize = AtomicUsize::new(usize::MAX);
static HOOK: AtomicUsize = AtomicUsize::new(0);
static ASKED_SINCE_SIGN: AtomicUsize = AtomicUsize::new(0);
static SIGN: AtomicUsize = AtomicUsize::new(0);

/// A sign of life is given whenever this many bytes have been asked for since the last one.
const SIGN_EVERY: usize = 8 * 1024 * 1024;

/// Called with (bytes asked for, bytes in use, limit) when memory runs out. Must not allocate.
pub type OutOfMemoryHook = fn(usize, usize, usize);

/// Called every `SIGN_EVERY` bytes that were asked for. Must not call back into this module.
pub type SignOfLifeHook = fn();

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
        Self::sign(size);
        true
    }

    fn sign(size: usize) {
        if ASKED_SINCE_SIGN.fetch_add(size, Ordering::Relaxed) + size < SIGN_EVERY {
            return;
        }
        // Counted from nothing again before the hook runs: whatever it does starts no second sign.
        ASKED_SINCE_SIGN.store(0, Ordering::Relaxed);
        let hook = SIGN.load(Ordering::Relaxed);
        if hook != 0 {
            // SAFETY: the only value ever stored is a valid `SignOfLifeHook`.
            let hook: SignOfLifeHook = unsafe { std::mem::transmute(hook) };
            hook();
        }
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
        pointer
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        System.dealloc(pointer, layout);
        USED.fetch_sub(layout.size(), Ordering::Relaxed);
    }

    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let old_size = layout.size();
        if new_size > old_size && !Self::claim(new_size - old_size) {
            return std::ptr::null_mut();
        }
        let moved = System.realloc(pointer, layout, new_size);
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

/// The most the module may hold from now on. `None` removes the limit.
pub fn set_limit(bytes: Option<usize>) {
    LIMIT.store(bytes.unwrap_or(usize::MAX), Ordering::Relaxed);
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

pub fn set_sign_of_life_hook(hook: Option<SignOfLifeHook>) {
    SIGN.store(hook.map(|hook| hook as usize).unwrap_or(0), Ordering::Relaxed);
}
