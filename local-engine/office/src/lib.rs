//! The Office module: Word, Excel and PowerPoint documents to PDF, in the browser.
//!
//! The work is done by the converter `office2pdf` and the typesetter Typst inside it. This file
//! is the interface the engine's worker talks to: fonts are handed in as files, the few options
//! a tool page offers are set, and a document comes back as a PDF with what the converter had
//! to remark. Nothing here reads a file, fetches anything or keeps a document: a document is
//! borrowed for the call, and the PDF is handed over.

mod alloc;

use office2pdf::config::{ConvertOptions, Format, PaperSize, SlideRange, XlsxUiScript};
use office2pdf::error::{ConvertError, ConvertWarning};
use wasm_bindgen::prelude::*;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
extern "C" {
    /// The worker's side, the same one the engine's own modules report to
    /// (src/engine/failures.ts). It must exist before the first call.
    #[wasm_bindgen(js_namespace = __paperloomHost, js_name = outOfMemory)]
    fn host_out_of_memory(requested: f64, used: f64, limit: f64);

    #[wasm_bindgen(js_namespace = __paperloomHost, js_name = panicked)]
    fn host_panicked(message: &str);

    /// A sign of life in the middle of a conversion. A worker that has no such function, or
    /// whose function fails, must not stop the conversion: what it throws is caught.
    #[wasm_bindgen(catch, js_namespace = __paperloomHost, js_name = alive)]
    fn host_alive() -> Result<(), JsValue>;
}

#[cfg(target_arch = "wasm32")]
fn out_of_memory(requested: usize, used: usize, limit: usize) {
    host_out_of_memory(requested as f64, used as f64, if limit == usize::MAX { -1.0 } else { limit as f64 });
}

#[cfg(target_arch = "wasm32")]
fn alive() {
    let _ = host_alive();
}

/// Before anything else: the worker is told why, should the module ever stop - memory that ran
/// out, or a defect of the converter - so that it can say more than "it stopped".
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen(start)]
pub fn start() {
    alloc::set_out_of_memory_hook(Some(out_of_memory));
    alloc::set_sign_of_life_hook(Some(alive));
    std::panic::set_hook(Box::new(|info| host_panicked(&info.to_string())));
}

/// The most the module may hold from now on, in bytes - its fonts, the document and everything
/// the converter and the typesetter make of it. Zero or less removes the limit. A conversion
/// that needs more stops, and the module must not be used again.
#[wasm_bindgen(js_name = setMemoryLimit)]
pub fn set_memory_limit(bytes: f64) {
    alloc::set_limit((bytes > 0.0).then_some(bytes as usize));
}

/// What the module holds right now, in bytes, as its allocator counts it.
#[wasm_bindgen(js_name = memoryUsed)]
pub fn memory_used() -> f64 {
    alloc::used() as f64
}

/// The most the module has held since the peak was last reset.
#[wasm_bindgen(js_name = memoryPeak)]
pub fn memory_peak() -> f64 {
    alloc::peak() as f64
}

#[wasm_bindgen(js_name = resetMemoryPeak)]
pub fn reset_memory_peak() {
    alloc::reset_peak();
}

/// A converter with the fonts it was given and the options of one task.
#[wasm_bindgen]
pub struct Office {
    options: ConvertOptions,
}

impl Default for Office {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl Office {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Office {
        // A workbook names its usual font through its theme, and which face that is depends on
        // the language Excel runs in. The converter's own default is an Excel with a Korean
        // interface; this application is in English.
        let options = ConvertOptions {
            xlsx_ui_script: XlsxUiScript::Latin,
            ..ConvertOptions::default()
        };
        Office { options }
    }

    /// A font file - TrueType, OpenType or a collection - that documents may ask for by name.
    #[wasm_bindgen(js_name = addFont)]
    pub fn add_font(&mut self, data: &[u8]) {
        self.options.font_bytes.push(data.to_vec());
    }

    /// How many font files this converter was given.
    #[wasm_bindgen(js_name = fontCount)]
    pub fn font_count(&self) -> usize {
        self.options.font_bytes.len()
    }

    /// The family that stands in where no other font of a document has a character; "" for none.
    #[wasm_bindgen(js_name = setLastResort)]
    pub fn set_last_resort(&mut self, family: &str) {
        let family = family.trim();
        self.options.last_resort_font_family = if family.is_empty() { None } else { Some(family.to_string()) };
    }

    /// The paper: "" for what the document says, or "a4", "letter", "legal".
    #[wasm_bindgen(js_name = setPaper)]
    pub fn set_paper(&mut self, paper: &str) -> Result<(), JsValue> {
        self.options.paper_size = match paper.trim() {
            "" => None,
            named => Some(PaperSize::parse(named).map_err(|reason| JsValue::from_str(&reason))?),
        };
        Ok(())
    }

    /// The orientation: -1 for what the document says, 0 for portrait, 1 for landscape.
    #[wasm_bindgen(js_name = setLandscape)]
    pub fn set_landscape(&mut self, landscape: i32) {
        self.options.landscape = match landscape {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        };
    }

    /// The sheets of a workbook that are to be printed, one name a line; "" for every sheet the
    /// workbook does not hide.
    #[wasm_bindgen(js_name = setSheets)]
    pub fn set_sheets(&mut self, names: &str) {
        let wanted: Vec<String> = names.lines().map(str::trim).filter(|name| !name.is_empty()).map(str::to_string).collect();
        self.options.sheet_names = if wanted.is_empty() { None } else { Some(wanted) };
    }

    /// Whether the slides a presentation hides are printed as well.
    #[wasm_bindgen(js_name = setHiddenSlides)]
    pub fn set_hidden_slides(&mut self, include: bool) {
        self.options.include_hidden_slides = include;
    }

    /// The slides of a presentation that are to be printed: from `first` to `last`, counted from
    /// 1 as the presentation counts them, hidden ones included in the count. 0 for `first`
    /// means all of them. A long presentation is converted a part at a time with this: what a
    /// part takes is given back before the next one.
    #[wasm_bindgen(js_name = setSlides)]
    pub fn set_slides(&mut self, first: u32, last: u32) {
        self.options.slide_range = if first == 0 { None } else { Some(SlideRange::new(first, last.max(first))) };
    }

    /// Convert a document. `format` is "docx", "xlsx" or "pptx".
    ///
    /// A document that cannot be converted fails with a text that begins with the kind of the
    /// failure and a colon - "protected", "unreadable", "unconvertible" or "unsupported" - and
    /// goes on with what the converter said.
    pub fn convert(&self, data: &[u8], format: &str) -> Result<Converted, JsValue> {
        let known = Format::from_extension(format).ok_or_else(|| JsValue::from_str(&format!("unsupported: {format}")))?;
        let converted = office2pdf::convert_bytes(data, known, &self.options);
        // What the typesetter remembered of this document is of no use to the next one. Kept, it
        // would add up: the memory of a module grows with every document and never shrinks.
        comemo::evict(0);
        let result = converted.map_err(|error| JsValue::from_str(&failure(&error)))?;
        Ok(Converted {
            pdf: result.pdf,
            pages: result.metrics.as_ref().map_or(0, |metrics| metrics.page_count),
            warnings: result.warnings.iter().map(ToString::to_string).collect(),
            remarks: result.warnings.iter().map(remark).collect(),
        })
    }

    /// What the converter hands the typesetter for this document, with the fonts and the options
    /// of this task: its source, as text. Only in a module built for looking into a conversion
    /// (the feature `inspect`), never in the application's.
    #[cfg(feature = "inspect")]
    #[wasm_bindgen(js_name = typstSource)]
    pub fn typst_source(&self, data: &[u8], format: &str) -> Result<String, JsValue> {
        let known = Format::from_extension(format).ok_or_else(|| JsValue::from_str(&format!("unsupported format: {format}")))?;
        office2pdf::typst_source(data, known, &self.options).map_err(|error| JsValue::from_str(&error.to_string()))
    }
}

/// The kind of a failure, and what the converter said of it.
fn failure(error: &ConvertError) -> String {
    let kind = match error {
        // The converter says this of every file in the container that Office wrote before 2007:
        // a document under a password is such a file, and so is an old .doc, .xls or .ppt.
        ConvertError::UnsupportedEncryption => "protected",
        ConvertError::Parse(_) | ConvertError::Io(_) => "unreadable",
        ConvertError::Render(_) => "unconvertible",
        ConvertError::UnsupportedFormat(_) => "unsupported",
    };
    format!("{kind}: {error}")
}

/// A remark as fields, for a page that puts it into its own words: the kind, the format of the
/// document, and what the remark is about - with a tab between them.
fn remark(warning: &ConvertWarning) -> String {
    let plain = |text: &str| text.replace(['\t', '\n', '\r'], " ");
    match warning {
        ConvertWarning::FallbackUsed { format, from, to } => format!("fallback\t{}\t{}\t{}", plain(format), plain(from), plain(to)),
        ConvertWarning::UnsupportedElement { format, element } => format!("unsupported\t{}\t{}", plain(format), plain(element)),
        ConvertWarning::PartialElement { format, element, detail } => format!("partial\t{}\t{}\t{}", plain(format), plain(element), plain(detail)),
        ConvertWarning::ParseSkipped { format, reason } => format!("skipped\t{}\t{}", plain(format), plain(reason)),
    }
}

/// A converted document: the PDF, and what the converter had to remark.
#[wasm_bindgen]
pub struct Converted {
    pdf: Vec<u8>,
    pages: u32,
    warnings: Vec<String>,
    remarks: Vec<String>,
}

#[wasm_bindgen]
impl Converted {
    /// The size of the PDF in bytes.
    #[wasm_bindgen(getter)]
    pub fn size(&self) -> usize {
        self.pdf.len()
    }

    /// The PDF. It is handed over, not copied: it can be taken once.
    #[wasm_bindgen(js_name = takePdf)]
    pub fn take_pdf(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.pdf)
    }

    /// The number of pages of the PDF, as the typesetter counted them; 0 where it did not say.
    #[wasm_bindgen(getter)]
    pub fn pages(&self) -> u32 {
        self.pages
    }

    /// What the converter remarked, one remark a line, in its own words: a font that stood in
    /// for another, an element it does not draw, a part it passed over.
    #[wasm_bindgen(getter)]
    pub fn warnings(&self) -> String {
        self.warnings.join("\n")
    }

    /// The same remarks as fields, one remark a line: "fallback", the format, what was asked for
    /// and what stood in; "unsupported", the format and the element; "partial", the format, the
    /// element and what is missing of it; "skipped", the format and the reason.
    #[wasm_bindgen(getter)]
    pub fn remarks(&self) -> String {
        self.remarks.join("\n")
    }
}

/// The version of this module and of the converter inside it.
#[wasm_bindgen(js_name = officeVersion)]
pub fn office_version() -> String {
    format!("paperloom-office {} (office2pdf 0.11.1)", env!("CARGO_PKG_VERSION"))
}
