//! The tools that have to see what a page shows.
//!
//! Everything in the core rearranges, marks or protects a PDF without knowing what its pages
//! look like. The tools here draw pages and read their text, with a renderer that is several
//! times the size of the core. They are therefore a module of their own, which a browser
//! fetches only for these tools. The module holds the core as well, so that one tool can read a
//! page with the renderer and write a PDF with the core.

pub mod compare;
pub mod compress;
pub mod content;
pub mod crop_auto;
pub mod diff;
pub mod doc;
pub mod draw;
pub mod encode;
pub mod find;
pub mod flatten_images;
pub mod forms;
pub mod lex;
pub mod marks;
pub mod ocr;
pub mod pattern;
pub mod redact;
pub mod text;
pub mod to_html;
pub mod to_images;
pub mod to_text;

/// The renderer, for the program that asks it questions directly.
pub use hayro;
/// The writer of JPEG files: see the crate it lives in for why it is not a part of this one.
pub use paperloom_pixels::jpeg;
use paperloom_core::options::Options;
use paperloom_core::session::{Context, Tool};
use paperloom_core::Outcome;

/// The version reported to the page, so that a report can say which engine produced it.
pub const RENDER_VERSION: &str = concat!("paperloom-render ", env!("CARGO_PKG_VERSION"), " (hayro 0.9.0)");

/// The tool with this name: one of this crate, one of the tools that put something on pages, or
/// one of the core.
pub fn create(tool: &str, options: &Options, cx: &mut Context) -> Outcome<Box<dyn Tool>> {
    Ok(match tool {
        "pdf-to-jpg" => Box::new(to_images::ToImages::new(options, to_images::Format::Jpeg)?),
        "pdf-to-png" => Box::new(to_images::ToImages::new(options, to_images::Format::Png)?),
        "pdf-to-txt" => Box::new(to_text::ToText::new(options)?),
        "compare-pdf" => Box::new(compare::Compare::new(options)?),
        "pdf-to-html" => Box::new(to_html::ToHtml::new(options)?),
        "compress-pdf" => Box::new(compress::Compress::new(options)?),
        "optimize-pdf" => Box::new(compress::Optimize::new(options)?),
        "redact-pdf" => Box::new(redact::Redact::new(options)?),
        // A question, not a tool: where something stands in a file. It answers without a file.
        "find-text" => Box::new(redact::FindText::new(options)?),
        // The other ways to crop do not have to look at the pages: they are tools of the core.
        "crop-pdf" if crops_by_looking(options) => Box::new(crop_auto::CropAuto::new(options)?),
        // Pages that become pictures have to be drawn, and a mark that follows the text has to
        // read it. Every other job of these tools does not look at the pages.
        "flatten-pdf" if paperloom_edit::needs_pages(tool, options) => Box::new(flatten_images::FlattenToImages::new(options)?),
        editor if paperloom_edit::needs_pages(editor, options) => Box::new(marks::EditSeen::new(editor, options)?),
        other => return paperloom_edit::create(other, options, cx),
    })
}

/// Whether the engine this one replaces would have taken an option for given (`if value:` there):
/// nothing, an empty text, zero and "no" all count as not given.
pub(crate) fn given(value: Option<&paperloom_core::Value>) -> bool {
    use paperloom_core::Value;
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Int(number)) => *number != 0,
        Some(Value::Float(number)) => *number != 0.0,
        Some(Value::Text(text)) => !text.is_empty(),
        Some(Value::List(items)) => !items.is_empty(),
        Some(Value::Map(entries)) => !entries.is_empty(),
    }
}

fn crops_by_looking(options: &Options) -> bool {
    paperloom_core::options::find(options, "mode").is_some_and(|mode| *mode == paperloom_core::Value::from("auto"))
}

/// Whether a job needs this crate. Everything else is done by the core alone.
pub fn is_render_job(tool: &str, options: &Options) -> bool {
    matches!(tool, "pdf-to-jpg" | "pdf-to-png" | "pdf-to-txt" | "compare-pdf" | "pdf-to-html" | "compress-pdf" | "optimize-pdf" | "redact-pdf" | "find-text")
        || (tool == "crop-pdf" && crops_by_looking(options))
        || paperloom_edit::needs_pages(tool, options)
}
