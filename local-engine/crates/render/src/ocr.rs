//! Recognising the text of pages that are pictures: scans and photographs.
//!
//! The engine does not recognise text. It draws such a page and hands the picture to a reader
//! that its surroundings give it - in a browser Tesseract, a module of its own that is fetched
//! when the first page needs it; for the native program whatever helper its caller names. So the
//! engine stays as small as it is, and a visitor who never turns recognition on never fetches it.

use std::cell::{Cell, RefCell};

use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_syntax::page::Page;
use hayro::RenderCache;
use paperloom_core::{EngineError, Outcome};

use crate::draw::{allowed, pixel_size, zoom_for, Canvas, Paper};

/// Reads the text of a picture. The pixels are four bytes each - red, green, blue and an alpha
/// that says nothing -, row after row from the top; with them come the width and the height in
/// pixels and the resolution in dots per inch. The answer is the text, or why there is none.
pub type Reader = Box<dyn Fn(&[u8], u32, u32, f64) -> Result<String, String>>;

thread_local! {
    static READER: RefCell<Option<Reader>> = const { RefCell::new(None) };
    static OFFERED: Cell<bool> = const { Cell::new(false) };
    static WANTED: Cell<bool> = const { Cell::new(false) };
}

/// The resolution a page is drawn at to be read: what recognition is trained for.
pub const DPI: f64 = 300.0;
/// No page is handed over with more pixels than this - a sheet of A4 at 300 dots per inch has
/// 8.7 million. A larger page is drawn at a lower resolution: its letters are larger as well.
pub const MOST_PIXELS: f64 = 12_000_000.0;

/// Give the engine its reader.
pub fn set_reader(reader: Reader) {
    READER.with(|held| *held.borrow_mut() = Some(reader));
    offer();
}

/// The surroundings can get a reader when one is wanted (`take_wanted`): recognition may be
/// recommended to the visitor.
pub fn offer() {
    OFFERED.with(|offered| offered.set(true));
}

pub fn offered() -> bool {
    OFFERED.with(Cell::get)
}

/// Whether a job needed the reader since this was last asked and it was not there. What the
/// engine made of that job is not to be used: the reader is to be given to the engine
/// (`set_reader`), and the job run again.
pub fn take_wanted() -> bool {
    WANTED.with(|wanted| wanted.replace(false))
}

fn unavailable() -> EngineError {
    EngineError::new("TOOL_UNAVAILABLE", "Text recognition (OCR) is not available here. Turn off OCR to convert the selectable text only.").with("requires", "ocr")
}

/// The scale a page is drawn at to be read.
pub fn zoom_of(page: &Page<'_>) -> f64 {
    let zoom = zoom_for(page, DPI);
    let (width, height) = pixel_size(page, zoom);
    let pixels = f64::from(width) * f64::from(height);
    if pixels > MOST_PIXELS {
        zoom * (MOST_PIXELS / pixels).sqrt()
    } else {
        zoom
    }
}

/// The text of a page as the reader recognises it in its picture. `number` and `name` are for
/// what is said when it cannot be done: the page as the visitor counts it, and its file.
pub fn recognise<'a>(page: &'a Page<'a>, settings: &InterpreterSettings, canvas: &mut Canvas, number: usize, name: &str) -> Outcome<String> {
    if READER.with(|held| held.borrow().is_none()) {
        WANTED.with(|wanted| wanted.set(true));
        return Err(unavailable());
    }
    let zoom = zoom_of(page);
    if !allowed(canvas.needs(page, zoom)) {
        return Err(EngineError::new("TOO_LARGE_FOR_DEVICE", format!("Page {number} of “{name}” is too large to have its text recognised with the memory this device allows.")).with("file", name).with("page", number));
    }
    // What the renderer learns about this page - a scan is one large picture - is of no use to the next.
    let cache = RenderCache::new();
    let pixels = canvas.draw(page, &cache, settings, zoom, Paper::White)?;
    drop(cache);
    let read = READER.with(|held| match held.borrow().as_ref() {
        Some(reader) => reader(&pixels.data, pixels.width, pixels.height, zoom * 72.0),
        None => Err("no reader".to_string()),
    });
    // The next page is drawn where this one was.
    canvas.take_back(pixels);
    match read {
        // A reader ends a page with a form feed; here the pages are parted by whoever asked.
        Ok(text) => Ok(text.replace("\r\n", "\n").replace('\u{c}', "")),
        Err(reason) => Err(EngineError::new("CONVERSION_FAILED", format!("Text recognition failed on page {number}: {}", reason.chars().take(160).collect::<String>())).with("file", name).with("page", number)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_reader_is_asked_for_once_and_used_when_it_is_there() {
        assert!(!offered() && !take_wanted());
        offer();
        assert!(offered());
        WANTED.with(|wanted| wanted.set(true));
        assert!(take_wanted() && !take_wanted(), "asked once, told once");
        set_reader(Box::new(|pixels, width, height, dpi| Ok(format!("{} bytes, {width} by {height} at {dpi}", pixels.len()))));
        let answer = READER.with(|held| held.borrow().as_ref().unwrap()(&[0; 8], 2, 1, 300.0));
        assert_eq!(answer.unwrap(), "8 bytes, 2 by 1 at 300");
        assert_eq!(unavailable().code, "TOOL_UNAVAILABLE");
    }
}
