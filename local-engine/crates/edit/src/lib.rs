//! The tools that put something on the pages of a PDF.
//!
//! - The eight tools of the editor place elements on pages: text, pictures, shapes, freehand
//!   drawings, marks that follow the text, notes and comments (`place.rs`).
//! - Fill PDF forms writes the values of the fields of a form, with the picture every field
//!   shows of its value (`forms.rs`).
//! - Flatten PDF makes annotations and form fields part of the page (`bake.rs`).
//! - A field or a remark that brings no picture of itself is given the one a reader would draw
//!   (`forms.rs`, `annotations.rs`) - for Flatten PDF, and for the tools that draw and read
//!   pages (`looks.rs`).
//! - TXT to PDF makes pages out of a text file (`txt.rs`).
//!
//! Like the core, nothing here knows what a page looks like. Two things do need that - a mark
//! that follows the lines of the text, and a page that is turned into a picture - and they are
//! asked of whoever can read and draw pages: `marks::Reader` is the question, and the crate
//! that draws pages answers it. A job that needs neither runs with this crate and the core
//! alone, in a module a browser fetches for these tools only.

pub mod annotations;
pub mod bake;
pub mod elements;
pub mod forms;
pub mod inline;
pub mod letters;
pub mod looks;
pub mod marks;
pub mod paint;
pub mod place;
pub mod txt;

use paperloom_core::options::{find, items, opt_bool, Options};
use paperloom_core::session::{Context, Tool};
use paperloom_core::tools::{per_file, single_file};
use paperloom_core::{EngineError, Outcome, Value};

/// The version reported to the page, so that a report can say which engine produced it.
pub const EDIT_VERSION: &str = concat!("paperloom-edit ", env!("CARGO_PKG_VERSION"));

/// The tool with this name: one of this crate, or one of the core.
pub fn create(tool: &str, options: &Options, cx: &mut Context) -> Outcome<Box<dyn Tool>> {
    Ok(match tool {
        name if place::is_editor(name) => single_file(place::Alone::new(place::Edit::new(name, options)?)),
        "fill-pdf-forms" => single_file(forms::Fill::new(options)?),
        "flatten-pdf" => per_file(bake::Flatten::new(options)?),
        "txt-to-pdf" => Box::new(txt::TextToPdf::new(options)?),
        other => return paperloom_core::tools::create(other, options, cx),
    })
}

/// Whether a job of one of these tools has to see what the pages show: a mark that follows the
/// text has to read it, what is erased has to be found, and pages that become pictures have to
/// be drawn. Such a job is run by the module that draws pages; every other one by this crate
/// and the core alone.
pub fn needs_pages(tool: &str, options: &Options) -> bool {
    if tool == "flatten-pdf" {
        return opt_bool(options, "rasterize", false);
    }
    if !place::is_editor(tool) {
        return false;
    }
    let marks = items(find(options, "elements")).iter().any(|element| match element {
        Value::Map(entries) => entries.iter().any(|(key, value)| key == "type" && matches!(value, Value::Text(kind) if marks::is_mark(kind) || kind == place::ERASE)),
        _ => false,
    });
    marks || (tool == "highlight-text" && !items(find(options, "searches")).is_empty())
}

/// The answer for a picture that was given for an element and cannot be read.
pub fn unreadable_picture(name: &str) -> EngineError {
    EngineError::new("UNSUPPORTED_FILE", format!("“{name}” is not a readable image."))
}

/// The answer when a job that has to see the pages reaches a module that cannot. The page sends
/// such a job to the module that draws (`needs_pages`), so a visitor reads this only where that
/// module could not be fetched or is not part of the build.
pub(crate) fn cannot_see_pages(what: &str) -> EngineError {
    EngineError::new("UNSUPPORTED_ON_DEVICE", format!("{what} is not available on this device yet."))
}
