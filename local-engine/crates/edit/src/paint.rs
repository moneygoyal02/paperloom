//! Small pieces of drawing, as they are written into a page or into the picture of an annotation.
//!
//! Everything here is in the coordinates of the page itself: points, from the lower left corner.

use std::collections::BTreeMap;
use std::io::Write;

use paperloom_core::lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};
use paperloom_core::pages::{resource_name, short_number, Rect};
use paperloom_core::pdf::real;
use paperloom_core::text::{Embedded, Fonts};
use paperloom_core::{EngineError, Outcome};

pub type Point = (f64, f64);

/// A number as it is written into a drawing.
pub fn n(value: f64) -> String {
    short_number(value)
}

/// Where a piece of drawing looks up the fonts, pictures and settings it names.
pub enum Names {
    /// Among the resources of a page.
    Page(ObjectId),
    /// Among resources of its own, which are put together here.
    Own(Dictionary),
}

impl Names {
    pub fn own() -> Self {
        Names::Own(Dictionary::new())
    }

    /// The name of `target` in the list `category`: "Font", "XObject" or "ExtGState". What is
    /// not in the list yet gets a name that starts with `prefix`.
    pub fn name(&mut self, document: &mut Document, category: &str, prefix: &str, target: ObjectId) -> Outcome<String> {
        match self {
            Names::Page(page) => resource_name(document, *page, category, prefix, target),
            Names::Own(resources) => {
                if !matches!(resources.get(category.as_bytes()), Ok(Object::Dictionary(_))) {
                    resources.set(category, Dictionary::new());
                }
                let group = resources.get_mut(category.as_bytes()).and_then(Object::as_dict_mut).map_err(EngineError::internal)?;
                if let Some((name, _)) = group.iter().find(|(_, value)| value.as_reference().is_ok_and(|id| id == target)) {
                    return Ok(String::from_utf8_lossy(name).into_owned());
                }
                let name = format!("{prefix}{}", group.len() + 1);
                group.set(name.clone(), target);
                Ok(name)
            }
        }
    }

    /// The resources that were put together; nothing for a page, which has its own.
    pub fn into_resources(self) -> Dictionary {
        match self {
            Names::Page(_) => Dictionary::new(),
            Names::Own(resources) => resources,
        }
    }
}

/// The settings that make a drawing partly transparent, each made once for a document.
#[derive(Default)]
pub struct States {
    made: BTreeMap<(u32, bool), ObjectId>,
}

impl States {
    /// The instruction that makes what follows show through by this much. With `marker` the
    /// drawing darkens what is under it instead of covering it, as a text marker does. Nothing
    /// for a drawing that simply covers what is under it.
    pub fn apply(&mut self, document: &mut Document, names: &mut Names, opacity: f64, marker: bool) -> Outcome<String> {
        if opacity >= 1.0 && !marker {
            return Ok(String::new());
        }
        let opacity = opacity.clamp(0.0, 1.0);
        let key = ((opacity * 1000.0).round() as u32, marker);
        let state = *self.made.entry(key).or_insert_with(|| {
            let mut state = dictionary! { "Type" => "ExtGState", "ca" => real(opacity), "CA" => real(opacity) };
            if marker {
                state.set("BM", "Multiply");
            }
            document.add_object(state)
        });
        Ok(format!("/{} gs\n", names.name(document, "ExtGState", "PlGs", state)?))
    }
}

/// Streams shorter than this are written as they are.
const SMALLEST_TO_COMPRESS: usize = 512;

/// A stream of a document, compressed where that makes it smaller: a freehand drawing can be
/// megabytes of numbers.
pub fn stream(mut head: Dictionary, content: Vec<u8>) -> Stream {
    if content.len() >= SMALLEST_TO_COMPRESS {
        let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::new(6));
        if let Some(compressed) = encoder.write_all(&content).ok().and_then(|_| encoder.finish().ok()) {
            if compressed.len() + 32 < content.len() {
                head.set("Filter", "FlateDecode");
                return Stream::new(head, compressed).with_compression(false);
            }
        }
    }
    Stream::new(head, content)
}

pub fn fill_colour(colour: [f64; 3]) -> String {
    format!("{} rg\n", colour.map(n).join(" "))
}

pub fn stroke_colour(colour: [f64; 3]) -> String {
    format!("{} RG\n", colour.map(n).join(" "))
}

/// The settings of a line: its width, round ends and round corners.
pub fn pen(width: f64) -> String {
    format!("{} w 1 J 1 j\n", n(width))
}

pub fn rect_path(rect: &Rect) -> String {
    format!("{} {} {} {} re\n", n(rect.x0), n(rect.y0), n(rect.width()), n(rect.height()))
}

/// The ellipse that fills a rectangle, as four curves.
pub fn ellipse_path(rect: &Rect) -> String {
    const ROUND: f64 = 0.552_284_749_8;
    let (cx, cy) = ((rect.x0 + rect.x1) / 2.0, (rect.y0 + rect.y1) / 2.0);
    let (rx, ry) = (rect.width() / 2.0, rect.height() / 2.0);
    let (kx, ky) = (rx * ROUND, ry * ROUND);
    let curve = |a: Point, b: Point, c: Point| format!("{} {} {} {} {} {} c\n", n(a.0), n(a.1), n(b.0), n(b.1), n(c.0), n(c.1));
    let mut path = format!("{} {} m\n", n(cx + rx), n(cy));
    path.push_str(&curve((cx + rx, cy + ky), (cx + kx, cy + ry), (cx, cy + ry)));
    path.push_str(&curve((cx - kx, cy + ry), (cx - rx, cy + ky), (cx - rx, cy)));
    path.push_str(&curve((cx - rx, cy - ky), (cx - kx, cy - ry), (cx, cy - ry)));
    path.push_str(&curve((cx + kx, cy - ry), (cx + rx, cy - ky), (cx + rx, cy)));
    path.push_str("h\n");
    path
}

/// A line through these points.
pub fn polyline(points: &[Point]) -> String {
    let mut path = String::with_capacity(points.len() * 16);
    for (position, point) in points.iter().enumerate() {
        path.push_str(&n(point.0));
        path.push(' ');
        path.push_str(&n(point.1));
        path.push_str(if position == 0 { " m\n" } else { " l\n" });
    }
    path
}

/// The rectangle that a line of this width drawn along it does not leave: `rect`, made smaller
/// by half the width on every side - or less, for a rectangle too small for that.
pub fn inside(rect: &Rect, width: f64) -> Rect {
    let by = (width / 2.0).min(rect.width() / 2.0).min(rect.height() / 2.0).max(0.0);
    Rect { x0: rect.x0 + by, y0: rect.y0 + by, x1: rect.x1 - by, y1: rect.y1 - by }
}

/// How a shape is drawn: the colour of its line, the colour it is filled with, the width of its line.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Look {
    pub stroke: Option<[f64; 3]>,
    pub fill: Option<[f64; 3]>,
    pub width: f64,
}

/// A rectangle or an ellipse. Its line lies inside `around`, as a box on a screen has its border.
pub fn shape(ellipse: bool, around: &Rect, look: &Look) -> String {
    let mut drawing = String::new();
    if let Some(fill) = look.fill {
        drawing.push_str(&fill_colour(fill));
    }
    if let Some(stroke) = look.stroke {
        drawing.push_str(&stroke_colour(stroke));
        drawing.push_str(&pen(look.width));
    }
    let path = if look.stroke.is_some() { inside(around, look.width) } else { *around };
    drawing.push_str(&if ellipse { ellipse_path(&path) } else { rect_path(&path) });
    drawing.push_str(match (look.fill.is_some(), look.stroke.is_some()) {
        (true, true) => "B\n",
        (true, false) => "f\n",
        (false, true) => "S\n",
        (false, false) => "n\n",
    });
    drawing
}

/// The corners of the head of an arrow from `start` to `end`: where its line ends, and the two
/// corners beside that.
pub fn arrow_head(start: Point, end: Point, width: f64) -> (Point, Point, Point) {
    let length = (end.0 - start.0).hypot(end.1 - start.1).max(f64::MIN_POSITIVE);
    let head = (length * 0.6).min((width * 4.5).max(8.0));
    let unit = ((end.0 - start.0) / length, (end.1 - start.1) / length);
    let base = (end.0 - unit.0 * head, end.1 - unit.1 * head);
    let half = head * 0.42;
    (base, (base.0 - unit.1 * half, base.1 + unit.0 * half), (base.0 + unit.1 * half, base.1 - unit.0 * half))
}

/// A straight line, with the head of an arrow at its end if asked.
pub fn segment(start: Point, end: Point, arrow: bool, colour: [f64; 3], width: f64) -> String {
    let mut drawing = stroke_colour(colour);
    drawing.push_str(&pen(width));
    if arrow {
        let (base, left, right) = arrow_head(start, end, width);
        drawing.push_str(&polyline(&[start, base]));
        drawing.push_str("S\n");
        drawing.push_str(&fill_colour(colour));
        drawing.push_str(&polyline(&[end, left, right]));
        drawing.push_str("h f\n");
    } else {
        drawing.push_str(&polyline(&[start, end]));
        drawing.push_str("S\n");
    }
    drawing
}

/// Freehand lines. A line of one point is a dot.
pub fn ink(strokes: &[Vec<Point>], colour: [f64; 3], width: f64) -> String {
    let mut drawing = String::new();
    for points in strokes {
        match points.as_slice() {
            [] => {}
            [dot] => {
                let radius = width / 2.0;
                drawing.push_str(&fill_colour(colour));
                drawing.push_str(&ellipse_path(&Rect { x0: dot.0 - radius, y0: dot.1 - radius, x1: dot.0 + radius, y1: dot.1 + radius }));
                drawing.push_str("f\n");
            }
            line => {
                drawing.push_str(&stroke_colour(colour));
                drawing.push_str(&pen(width));
                drawing.push_str(&polyline(line));
                drawing.push_str("S\n");
            }
        }
    }
    drawing
}

/// One line of text whose baseline starts at (`x`, `y`). The colour is set by the caller.
pub fn text_line(document: &mut Document, names: &mut Names, fonts: &Fonts, embedded: &mut Embedded, text: &str, size: f64, x: f64, y: f64) -> Outcome<String> {
    let mut drawing = format!("1 0 0 1 {} {} Tm\n", n(x), n(y));
    for run in fonts.runs(text) {
        let font = fonts.object(document, embedded, run.font);
        let name = names.name(document, "Font", "PlF", font)?;
        drawing.push_str(&format!("/{name} {} Tf\n{} Tj\n", n(size), run.shown));
    }
    Ok(drawing)
}

/// Cut a text into lines that are at most `width` wide at this font size. The line breaks of
/// the text stay; a word that is wider than a line is cut where the line ends.
pub fn wrap(fonts: &Fonts, text: &str, size: f64, width: f64) -> Vec<String> {
    let mut lines = Vec::new();
    for paragraph in text.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        let mut line = String::new();
        for word in paragraph.split(' ') {
            let candidate = if line.is_empty() { word.to_string() } else { format!("{line} {word}") };
            if fonts.width(&candidate, size) <= width || line.is_empty() && fonts.width(word, size) <= width {
                line = candidate;
                continue;
            }
            if !line.is_empty() {
                lines.push(std::mem::take(&mut line));
            }
            // The word starts a line of its own; what does not fit goes on.
            for character in word.chars() {
                let mut longer = line.clone();
                longer.push(character);
                if !line.is_empty() && fonts.width(&longer, size) > width {
                    lines.push(std::mem::replace(&mut line, character.to_string()));
                } else {
                    line = longer;
                }
            }
        }
        lines.push(line);
    }
    lines
}

/// The smallest upright rectangle around these points; nothing for no points.
pub fn bounds(points: impl IntoIterator<Item = Point>) -> Option<Rect> {
    let mut around: Option<Rect> = None;
    for (x, y) in points {
        around = Some(match around {
            None => Rect { x0: x, y0: y, x1: x, y1: y },
            Some(rect) => Rect { x0: rect.x0.min(x), y0: rect.y0.min(y), x1: rect.x1.max(x), y1: rect.y1.max(y) },
        });
    }
    around
}

/// A rectangle made larger by `by` on every side.
pub fn grown(rect: &Rect, by: f64) -> Rect {
    Rect { x0: rect.x0 - by, y0: rect.y0 - by, x1: rect.x1 + by, y1: rect.y1 + by }
}

#[cfg(test)]
mod tests {
    use paperloom_core::text::{Face, Family};

    use super::*;

    fn sans() -> Fonts {
        Fonts::new(Face { family: Family::Sans, bold: false, italic: false })
    }

    #[test]
    fn shapes_are_written_as_pdf_draws_them() {
        let look = Look { stroke: Some([1.0, 0.0, 0.0]), fill: None, width: 4.0 };
        let drawing = shape(false, &Rect { x0: 10.0, y0: 20.0, x1: 110.0, y1: 70.0 }, &look);
        assert_eq!(drawing, "1 0 0 RG\n4 w 1 J 1 j\n12 22 96 46 re\nS\n");
        let filled = shape(false, &Rect { x0: 0.0, y0: 0.0, x1: 10.0, y1: 10.0 }, &Look { stroke: None, fill: Some([0.0, 0.5, 1.0]), width: 2.0 });
        assert_eq!(filled, "0 0.5 1 rg\n0 0 10 10 re\nf\n");
        assert!(shape(true, &Rect { x0: 0.0, y0: 0.0, x1: 10.0, y1: 10.0 }, &look).ends_with("h\nS\n"));
    }

    #[test]
    fn a_freehand_line_is_one_path_and_a_single_point_a_dot() {
        let drawing = ink(&[vec![(1.0, 1.0), (2.0, 2.0), (3.0, 1.0), (4.0, 2.0)], vec![(9.0, 9.0)]], [0.0; 3], 2.0);
        assert_eq!(drawing.matches(" l\n").count(), 3);
        assert_eq!(drawing.matches("S\n").count(), 1);
        assert_eq!(drawing.matches("f\n").count(), 1);
    }

    #[test]
    fn the_head_of_an_arrow() {
        let (base, left, right) = arrow_head((0.0, 0.0), (100.0, 0.0), 2.0);
        assert_eq!(base, (91.0, 0.0));
        assert!((left.1 - 3.78).abs() < 1e-9 && (right.1 + 3.78).abs() < 1e-9);
        // A short arrow has a short head.
        assert_eq!(arrow_head((0.0, 0.0), (10.0, 0.0), 2.0).0, (4.0, 0.0));
        assert!(segment((0.0, 0.0), (100.0, 0.0), true, [0.0; 3], 2.0).contains("h f"));
    }

    #[test]
    fn text_is_cut_into_lines_that_fit() {
        let fonts = sans();
        // "aaaa" is 4 x 5.56 = 22.24 wide at size 10, a space 2.78.
        assert_eq!(wrap(&fonts, "aaaa aaaa aaaa", 10.0, 50.0), vec!["aaaa aaaa", "aaaa"]);
        assert_eq!(wrap(&fonts, "one\n\ntwo", 10.0, 500.0), vec!["one", "", "two"]);
        assert_eq!(wrap(&fonts, "aaaaaaaaaa", 10.0, 23.0), vec!["aaaa", "aaaa", "aa"]);
        assert_eq!(wrap(&fonts, "", 10.0, 50.0), vec![""]);
    }

    #[test]
    fn names_of_their_own_are_counted_up() {
        let mut document = Document::with_version("1.7");
        let first = document.add_object(Dictionary::new());
        let second = document.add_object(Dictionary::new());
        let mut names = Names::own();
        assert_eq!(names.name(&mut document, "Font", "PlF", first).unwrap(), "PlF1");
        assert_eq!(names.name(&mut document, "Font", "PlF", second).unwrap(), "PlF2");
        assert_eq!(names.name(&mut document, "Font", "PlF", first).unwrap(), "PlF1");
        assert_eq!(names.name(&mut document, "XObject", "PlIm", first).unwrap(), "PlIm1");
        let resources = names.into_resources();
        assert_eq!(resources.get(b"Font").and_then(Object::as_dict).map(Dictionary::len).unwrap(), 2);
    }

    #[test]
    fn long_streams_are_compressed() {
        let short = stream(Dictionary::new(), b"q Q".to_vec());
        assert!(!short.dict.has(b"Filter"));
        let long = stream(Dictionary::new(), "1 2 m 3 4 l S\n".repeat(200).into_bytes());
        assert!(long.dict.has(b"Filter") && long.content.len() < 400);
    }
}
