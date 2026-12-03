//! The core of the engine as a module for a browser worker: the tools that rearrange, mark or
//! protect a PDF. What a worker can call is in `bindings.rs`.

#![cfg(target_arch = "wasm32")]

mod bindings;

/// The tools this module can make.
pub(crate) const FACTORY: paperloom_core::Factory = paperloom_core::tools::create;

pub(crate) fn version() -> String {
    paperloom_core::ENGINE_VERSION.to_string()
}
