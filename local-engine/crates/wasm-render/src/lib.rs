//! The engine with the tools that draw pages and read their text, as a module for a browser
//! worker. It holds the core as well, and a worker calls it exactly as it calls the core: the
//! bindings are the same file.

#![cfg(target_arch = "wasm32")]

#[path = "../../wasm/src/bindings.rs"]
mod bindings;

/// The tools this module can make: those that draw pages, and through them those of the core.
pub(crate) const FACTORY: paperloom_core::Factory = paperloom_render::create;

pub(crate) fn version() -> String {
    format!("{}; {}", paperloom_core::ENGINE_VERSION, paperloom_render::RENDER_VERSION)
}
