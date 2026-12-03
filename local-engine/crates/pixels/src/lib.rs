//! The work that is done for every pixel of a picture: packing pixels as a JPEG file, making
//! a picture smaller, and laying two pictures of pages over each other.
//!
//! It is a crate of its own for one reason: the browser module that draws pages is built for
//! size, and this is the part of our own code where the time of a job goes. A crate can be built
//! for speed by itself (`local-engine/Cargo.toml`, profile `wasm-render`); a part of a crate
//! cannot. Nothing here knows what a PDF is.

pub mod jpeg;
pub mod overlay;
pub mod scale;
