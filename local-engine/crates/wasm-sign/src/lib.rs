//! The engine with the digital signature of Sign PDF, as a module for a browser worker. It holds
//! the tools that put something on pages as well - a signature may come with a visible mark -
//! and through them the core, and a worker calls it exactly as it calls the core: the bindings
//! are the same file.
//!
//! It is a module of its own because of what a signature needs and nothing else does: reading
//! a certificate with its key, and the arithmetic of RSA and of two elliptic curves. A task
//! that brings a certificate fetches this module instead of the others; no other task does.

#![cfg(target_arch = "wasm32")]

#[path = "../../wasm/src/bindings.rs"]
mod bindings;

/// The tools this module can make: Sign PDF, and through it those that put something on pages and those of the core.
pub(crate) const FACTORY: paperloom_core::Factory = paperloom_sign::create;

pub(crate) fn version() -> String {
    paperloom_sign::version()
}
