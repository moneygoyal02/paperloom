//! The Office module: Word, Excel and PowerPoint documents to PDF, in the browser.
//!
//! The work is done by the converter `office2pdf` and the typesetter Typst inside it. This file
//! is the interface the engine's worker talks to: fonts are handed in as files, the few options
//! a tool page offers are set, and a document comes back as a PDF with what the converter had
//! to remark. Nothing here reads a file, fetches anything or keeps a document: a document is
//! borrowed for the call, and the PDF is handed over.

use office2pdf::config::{ConvertOptions, Format, PaperSize, XlsxUiScript};
use wasm_bindgen::prelude::*;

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

    /// Convert a document. `format` is "docx", "xlsx" or "pptx".
    pub fn convert(&self, data: &[u8], format: &str) -> Result<Converted, JsValue> {
        let known = Format::from_extension(format).ok_or_else(|| JsValue::from_str(&format!("unsupported format: {format}")))?;
        let result = office2pdf::convert_bytes(data, known, &self.options).map_err(|error| JsValue::from_str(&error.to_string()))?;
        Ok(Converted {
            pdf: result.pdf,
            warnings: result.warnings.iter().map(ToString::to_string).collect(),
        })
    }
}

/// A converted document: the PDF, and what the converter had to remark.
#[wasm_bindgen]
pub struct Converted {
    pdf: Vec<u8>,
    warnings: Vec<String>,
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

    /// What the converter remarked, one remark a line: a font that stood in for another, an
    /// element it does not draw, a part it passed over.
    #[wasm_bindgen(getter)]
    pub fn warnings(&self) -> String {
        self.warnings.join("\n")
    }
}

/// The version of this module and of the converter inside it.
#[wasm_bindgen(js_name = officeVersion)]
pub fn office_version() -> String {
    format!("paperloom-office {} (office2pdf 0.11.1)", env!("CARGO_PKG_VERSION"))
}
