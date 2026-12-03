//! Crop PDF: the visible part of pages made smaller - to a box drawn on the page, or by margins.
//!
//! Nothing is removed from the page; a reader shows less of it. Trimming white margins
//! automatically needs to see what a page draws: that is a tool of the module that draws pages,
//! which uses what is here (`targets`, `keep_part`).

use std::collections::BTreeSet;

use lopdf::{Document, ObjectId};

use crate::error::{EngineError, Outcome};
use crate::options::{entries, find, opt_float, opt_int, opt_str, Options};
use crate::pages::{crop_box, media_box, parse_pages, rotation, shown_to_own, visible_size, Rect};
use crate::session::Context;
use crate::tools::{Each, File};
use crate::Value;

const POINTS_PER_MM: f64 = 72.0 / 25.4;

/// A length in points.
pub fn to_points(value: f64, unit: &str) -> f64 {
    match unit {
        "mm" => value * POINTS_PER_MM,
        "cm" => value * POINTS_PER_MM * 10.0,
        "in" => value * 72.0,
        _ => value,
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    /// A part of the page, given as fractions of its width and height from the top left corner.
    Box { x: f64, y: f64, width: f64, height: f64 },
    /// So much is taken off each side, in points.
    Margins { left: f64, top: f64, right: f64, bottom: f64 },
}

pub struct Crop {
    mode: Mode,
    options: Vec<(String, Value)>,
    stats: Vec<(String, Value)>,
}

/// The pages a crop is for, counted from 0: all, the one that is shown, or those that are listed.
pub fn targets(options: &Options, page_count: usize) -> Outcome<Vec<usize>> {
    Ok(match opt_str(options, "scope", "all", Some(&["all", "current", "pages"]), 20)?.as_str() {
        "current" => vec![opt_int(options, "currentPage", 1, 1, page_count as i64)? as usize - 1],
        "pages" => parse_pages(find(options, "pages"), page_count, "pages")?.into_iter().collect::<BTreeSet<_>>().into_iter().collect(),
        _ => (0..page_count).collect(),
    })
}

/// Show only a part of a page from now on. The part is given as the page is shown: x to the
/// right and y down from the top left corner, in points. The answer is false when the part is
/// the whole page, so that nothing had to be done. `number` is the page as the visitor counts it.
pub fn keep_part(document: &mut Document, page: ObjectId, number: usize, (x0, y0, x1, y1): (f64, f64, f64, f64)) -> Outcome<bool> {
    let (shown_width, shown_height) = visible_size(document, page);
    let (keep_width, keep_height) = (x1 - x0, y1 - y0);
    if !(keep_width >= 8.0 && keep_height >= 8.0) {
        return Err(EngineError::invalid(format!("The crop area on page {number} is too small. Leave at least a few millimetres of page.")));
    }
    if (keep_width - shown_width).abs() < 0.5 && (keep_height - shown_height).abs() < 0.5 {
        return Ok(false);
    }
    let visible = crop_box(document, page);
    let turned = rotation(document, page);
    let (ax, ay) = shown_to_own(&visible, turned, x0, y0);
    let (bx, by) = shown_to_own(&visible, turned, x1, y1);
    let kept = Rect::new(ax, ay, bx, by).intersect(&media_box(document, page));
    document.get_dictionary_mut(page).map_err(EngineError::internal)?.set("CropBox", kept.to_object());
    Ok(true)
}

/// The answer when no page had anything to take off.
pub fn nothing_to_crop() -> EngineError {
    EngineError::new("NOTHING_TO_DO", "The crop area covers the whole page, so there is nothing to crop.")
}

impl Crop {
    pub fn new(options: &Options) -> Outcome<Self> {
        let mode = opt_str(options, "mode", "box", Some(&["box", "margins", "auto"]), 20)?;
        opt_str(options, "scope", "all", Some(&["all", "current", "pages"]), 20)?;
        let unit = opt_str(options, "unit", "mm", Some(&["mm", "pt", "in", "cm"]), 20)?;
        opt_float(options, "padding", 3.0, Some(0.0), Some(500.0))?;
        let mode = match mode.as_str() {
            "box" => {
                let given = entries(find(options, "box"));
                let part = |key: &str, default: f64| opt_float(given, key, default, Some(0.0), Some(1.0));
                Mode::Box { x: part("x", 0.0)?, y: part("y", 0.0)?, width: part("w", 1.0)?, height: part("h", 1.0)? }
            }
            "margins" => {
                let side = |key: &str| opt_float(options, key, 0.0, Some(0.0), Some(5000.0)).map(|value| to_points(value, &unit));
                Mode::Margins { left: side("left")?, top: side("top")?, right: side("right")?, bottom: side("bottom")? }
            }
            _ => {
                // Asked of the core alone: the tool that looks at the pages is not part of it.
                return Err(EngineError::new(
                    "UNSUPPORTED_ON_DEVICE",
                    "Trimming white margins automatically is not available on this device yet. Draw the crop area or set margins instead.",
                ))
            }
        };
        Ok(Self { mode, options: options.to_vec(), stats: Vec::new() })
    }
}

impl Each for Crop {
    fn suffix(&self) -> &'static str {
        "-cropped"
    }

    fn change(&mut self, cx: &mut Context, file: &mut File) -> Outcome<Option<Vec<(String, Value)>>> {
        let page_count = file.page_count();
        let targets = targets(&self.options, page_count)?;

        let pages = file.opened.pages.clone();
        let mut cropped = 0usize;
        for (sequence, &position) in targets.iter().enumerate() {
            let page = pages[position];
            let document = file.document();
            let (shown_width, shown_height) = visible_size(document, page);
            // The part to keep, as the page is shown: x to the right, y down from the top left corner.
            let part = match self.mode {
                Mode::Box { x, y, width, height } => (shown_width * x, shown_height * y, shown_width * (x + width).min(1.0), shown_height * (y + height).min(1.0)),
                Mode::Margins { left, top, right, bottom } => (left, top, shown_width - right, shown_height - bottom),
            };
            if keep_part(document, page, position + 1, part)? {
                cropped += 1;
            }
            if sequence % 20 == 0 {
                cx.progress(0.85 * (sequence + 1) as f64 / targets.len() as f64, &format!("Cropping page {} of {}", sequence + 1, targets.len()));
            }
        }

        if cropped == 0 {
            return Err(nothing_to_crop());
        }
        self.stats = vec![("pages".to_string(), Value::from(page_count)), ("cropped".to_string(), Value::from(cropped))];
        Ok(Some(Vec::new()))
    }

    fn end(&mut self, _cx: &mut Context, _files: usize) -> Outcome<Vec<(String, Value)>> {
        Ok(std::mem::take(&mut self.stats))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lengths_are_converted_to_points() {
        assert!((to_points(25.4, "mm") - 72.0).abs() < 1e-9);
        assert!((to_points(2.54, "cm") - 72.0).abs() < 1e-9);
        assert_eq!(to_points(2.0, "in"), 144.0);
        assert_eq!(to_points(7.5, "pt"), 7.5);
    }

    #[test]
    fn the_automatic_mode_says_that_it_is_not_here() {
        let options = vec![("mode".to_string(), Value::from("auto"))];
        assert_eq!(Crop::new(&options).err().map(|error| error.code), Some("UNSUPPORTED_ON_DEVICE"));
    }
}
