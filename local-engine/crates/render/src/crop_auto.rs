//! Crop PDF, automatically: the white margins around what a page shows are taken off.
//!
//! Every page is drawn small and searched for its first and last row and column that are not
//! white. What the page shows from then on is that part, with a little room around it. Nothing
//! is removed from the page; a reader shows less of it.

use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_syntax::page::Page;
use hayro::RenderCache;
use paperloom_core::crop::{keep_part, nothing_to_crop, targets, to_points};
use paperloom_core::options::{opt_float, opt_str, Options};
use paperloom_core::pdf::compress_plain_streams;
use paperloom_core::session::{Context, Draft, Tool};
use paperloom_core::tools::one_file_only;
use paperloom_core::{stem, InputFile, Outcome, Value};

use crate::doc::{self, Round};
use crate::draw::{grey, shown_size, Canvas, Paper};

/// A page is looked at with its longer side at most this many pixels long.
const LONGEST_LOOK: f64 = 1600.0;
/// A pixel this much darker than white paper, of 255, is part of what the page shows.
const NOT_WHITE: u8 = 12;

/// The rectangle around everything on a page that is not white, as the page is shown: x to the
/// right and y down from the top left corner, in points. Nothing for an empty page.
pub fn content_bounds<'a>(canvas: &mut Canvas, page: &'a Page<'a>, cache: &RenderCache<'a>, settings: &InterpreterSettings) -> Outcome<Option<(f64, f64, f64, f64)>> {
    let (width, height) = shown_size(page);
    let longest = width.max(height);
    let zoom = if longest > LONGEST_LOOK { LONGEST_LOOK / longest } else { 1.0 };
    let pixels = canvas.draw(page, cache, settings, zoom, Paper::White)?;
    let (columns, rows) = (pixels.width as usize, pixels.height as usize);
    let (mut left, mut top, mut right, mut bottom) = (columns, rows, 0usize, 0usize);
    for (row, line) in pixels.data.chunks_exact(columns * 4).enumerate() {
        let inked = |pixel: &[u8]| 255 - grey(pixel[0], pixel[1], pixel[2]) > NOT_WHITE;
        let Some(first) = line.chunks_exact(4).position(inked) else { continue };
        let last = columns - 1 - line.chunks_exact(4).rev().position(inked).unwrap_or(0);
        left = left.min(first);
        right = right.max(last + 1);
        top = top.min(row);
        bottom = row + 1;
    }
    canvas.take_back(pixels);
    if right <= left || bottom <= top {
        return Ok(None);
    }
    Ok(Some((left as f64 / zoom, top as f64 / zoom, right as f64 / zoom, bottom as f64 / zoom)))
}

pub struct CropAuto {
    options: Vec<(String, Value)>,
    /// The room left around what a page shows, in points.
    padding: f64,
    files: usize,
    due: Option<Draft>,
    stats: Vec<(String, Value)>,
}

impl CropAuto {
    pub fn new(options: &Options) -> Outcome<Self> {
        opt_str(options, "scope", "all", Some(&["all", "current", "pages"]), 20)?;
        let unit = opt_str(options, "unit", "mm", Some(&["mm", "pt", "in", "cm"]), 20)?;
        let padding = to_points(opt_float(options, "padding", 3.0, Some(0.0), Some(500.0))?, &unit);
        Ok(Self { options: options.to_vec(), padding, files: 0, due: None, stats: Vec::new() })
    }
}

impl Tool for CropAuto {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        if self.files > 0 {
            return Err(one_file_only());
        }
        self.files += 1;
        let (mut seen, opened) = doc::open_both(cx, input, 0, true)?;
        let Some(mut opened) = opened else { return Err(paperloom_core::EngineError::internal("the document was not kept")) };
        compress_plain_streams(&mut opened.document);
        let page_count = opened.pages.len();
        let targets = targets(&self.options, page_count)?;

        let watch = doc::Watch::new();
        let mut canvas = Canvas::new();
        let mut cropped = 0usize;
        let mut sequence = 0;
        while sequence < targets.len() {
            // What the renderer learns about fonts and pictures serves for one round of pages;
            // then it lets go of it, and of the pages it has read.
            let cache = RenderCache::new();
            let mut round = Round::default();
            while sequence < targets.len() && !round.is_over() {
                let position = targets[sequence];
                let page = seen.page(position)?;
                let (width, height) = shown_size(page);
                // An empty page is left as it is.
                if let Some((x0, y0, x1, y1)) = content_bounds(&mut canvas, page, &cache, &watch.settings)? {
                    let part = ((x0 - self.padding).max(0.0), (y0 - self.padding).max(0.0), (x1 + self.padding).min(width), (y1 + self.padding).min(height));
                    if keep_part(&mut opened.document, opened.pages[position], position + 1, part)? {
                        cropped += 1;
                    }
                }
                round.read(&seen, position);
                sequence += 1;
                cx.progress(0.85 * sequence as f64 / targets.len() as f64, &format!("Cropping page {} of {}", sequence, targets.len()));
            }
            drop(cache);
            seen.forget();
        }
        drop(canvas);
        // A margin is only white as far as the page could be drawn. Where something could not
        // be, cutting to what was seen might hide it.
        if watch.missed_something() {
            return Err(paperloom_core::EngineError::new(
                "CONVERSION_FAILED",
                format!("“{}” has text or pictures that this application cannot draw, so its margins cannot be found reliably. Draw the crop area or set margins instead.", seen.name),
            )
            .with("file", seen.name.as_str()));
        }
        if cropped == 0 {
            return Err(nothing_to_crop());
        }
        let seal = cx.keep(&opened);
        self.stats = vec![("pages".to_string(), Value::from(page_count)), ("cropped".to_string(), Value::from(cropped))];
        self.due = Some(Draft { name: format!("{}-cropped.pdf", stem(&seen.name)), document: opened.document, pages: page_count, extra: Vec::new(), seal });
        Ok(())
    }

    fn next(&mut self, _cx: &mut Context) -> Outcome<Option<Draft>> {
        Ok(self.due.take())
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(one_file_only());
        }
        Ok(std::mem::take(&mut self.stats))
    }
}
