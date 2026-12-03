//! The engine with the tools that put something on the pages of a PDF - the editor, the form
//! filler, Flatten PDF - as a module for a browser worker. It holds the core as well, and a
//! worker calls it exactly as it calls the core: the bindings are the same file.
//!
//! It is a module of its own so that the core, which every other tool fetches, does not grow by
//! what these tools need; and it is not part of the module that draws pages alone, because most
//! of their jobs never look at a page and should not have to fetch a renderer.

#![cfg(target_arch = "wasm32")]

#[path = "../../wasm/src/bindings.rs"]
mod bindings;

/// The tools this module can make: those that put something on pages, and through them those of the core.
pub(crate) const FACTORY: paperloom_core::Factory = paperloom_edit::create;

pub(crate) fn version() -> String {
    format!("{}; {}", paperloom_core::ENGINE_VERSION, paperloom_edit::EDIT_VERSION)
}
