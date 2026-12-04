//! Annotations: what a PDF holds apart from its pages - marks, notes, comments, shapes - and
//! the picture each of them shows of itself.
//!
//! A reader may draw an annotation as it sees fit, or draw the picture the file brings along
//! (its "appearance"). Every annotation made here brings its picture, so that it looks the same
//! everywhere - and so that it can be made part of the page later (`bake.rs`).

use paperloom_core::lopdf::{dictionary, text_string, Dictionary, Document, Object, ObjectId};
use paperloom_core::pages::{number, Rect};
use paperloom_core::pdf::real;
use paperloom_core::Outcome;

use crate::paint::{self, bounds, grown, n, Look, Names, Point, States};

/// What every annotation of a job says about itself.
pub struct Common<'a> {
    /// Who made it: shown by readers as the author of the remark.
    pub author: &'a str,
    /// When it was made, as PDF writes dates; nothing where the time is not known.
    pub date: Option<&'a str>,
}

/// Four corners of a stretch of text in the page's own coordinates: start above, end above,
/// start below, end below.
pub type Corners = [Point; 4];

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mark {
    Highlight,
    Underline,
    StrikeOut,
}

impl Mark {
    pub fn of(kind: &str) -> Option<Self> {
        Some(match kind {
            "highlight" => Mark::Highlight,
            "underline" => Mark::Underline,
            "strikeout" => Mark::StrikeOut,
            _ => return None,
        })
    }

    fn subtype(self) -> &'static str {
        match self {
            Mark::Highlight => "Highlight",
            Mark::Underline => "Underline",
            Mark::StrikeOut => "StrikeOut",
        }
    }

    /// The colour of a mark that names none.
    pub fn default_colour(self) -> [f64; 3] {
        match self {
            Mark::Highlight => [1.0, 0.92, 0.23],
            Mark::Underline => [0.1, 0.45, 0.9],
            Mark::StrikeOut => [0.9, 0.15, 0.15],
        }
    }
}

fn colour_object(colour: [f64; 3]) -> Object {
    Object::Array(colour.iter().map(|part| real(*part)).collect())
}

fn points_object(points: impl IntoIterator<Item = Point>) -> Object {
    Object::Array(points.into_iter().flat_map(|(x, y)| [real(x), real(y)]).collect())
}

/// The entries every annotation has.
fn annotation(subtype: &str, rect: &Rect, page: ObjectId, opacity: f64, contents: Option<&str>, common: &Common) -> Dictionary {
    let mut entries = dictionary! {
        "Type" => "Annot",
        "Subtype" => subtype,
        "Rect" => rect.to_object(),
        "P" => page,
        // Printed with the page.
        "F" => 4,
    };
    if !common.author.is_empty() {
        entries.set("T", text_string(common.author));
    }
    if let Some(contents) = contents.filter(|contents| !contents.is_empty()) {
        entries.set("Contents", text_string(contents));
    }
    if opacity < 1.0 {
        entries.set("CA", real(opacity));
    }
    if let Some(date) = common.date {
        entries.set("M", Object::string_literal(date));
        entries.set("CreationDate", Object::string_literal(date));
    }
    entries
}

/// The picture of an annotation: a drawing in the coordinates of the page, as large as `frame`.
pub fn picture(document: &mut Document, frame: &Rect, drawing: String, names: Names) -> ObjectId {
    let mut head = dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => frame.to_object() };
    let resources = names.into_resources();
    if !resources.is_empty() {
        head.set("Resources", resources);
    }
    document.add_object(paint::stream(head, drawing.into_bytes()))
}

fn finish(document: &mut Document, mut entries: Dictionary, frame: &Rect, drawing: String, names: Names) -> ObjectId {
    let look = picture(document, frame, drawing, names);
    entries.set("AP", dictionary! { "N" => look });
    document.add_object(entries)
}

/// Add annotations to the list of a page.
pub fn attach(document: &mut Document, page: ObjectId, annotations: &[ObjectId]) -> Outcome<()> {
    if annotations.is_empty() {
        return Ok(());
    }
    let mut list: Vec<Object> = listed(document, page);
    list.extend(annotations.iter().map(|id| Object::Reference(*id)));
    document.get_dictionary_mut(page).map_err(paperloom_core::EngineError::internal)?.set("Annots", list);
    Ok(())
}

/// The annotations of a page as its list has them: references, or what stands in the list itself.
pub fn listed(document: &Document, page: ObjectId) -> Vec<Object> {
    document
        .get_dictionary(page)
        .ok()
        .and_then(|entries| entries.get(b"Annots").ok())
        .and_then(|list| document.dereference(list).ok())
        .and_then(|(_, list)| list.as_array().ok())
        .cloned()
        .unwrap_or_default()
}

// --------------------------------------------------------------------------- what they look like

/// The drawing of a mark on text.
fn mark_drawing(mark: Mark, stretches: &[Corners], colour: [f64; 3]) -> String {
    let mut drawing = String::new();
    match mark {
        Mark::Highlight => {
            drawing.push_str(&paint::fill_colour(colour));
            for [start_above, end_above, start_below, end_below] in stretches {
                drawing.push_str(&paint::polyline(&[*start_above, *end_above, *end_below, *start_below]));
                drawing.push_str("h f\n");
            }
        }
        Mark::Underline | Mark::StrikeOut => {
            // How far up the stretch the line runs, from its lower edge: under the baseline, or
            // through the middle of the small letters.
            let raised = if mark == Mark::Underline { 0.125 } else { 0.42 };
            drawing.push_str(&paint::stroke_colour(colour));
            for [start_above, end_above, start_below, end_below] in stretches {
                let height = (start_above.0 - start_below.0).hypot(start_above.1 - start_below.1);
                let between = |below: &Point, above: &Point| (below.0 + (above.0 - below.0) * raised, below.1 + (above.1 - below.1) * raised);
                drawing.push_str(&format!("{} w 0 J\n", n((height * 0.055).max(0.5))));
                drawing.push_str(&paint::polyline(&[between(start_below, start_above), between(end_below, end_above)]));
                drawing.push_str("S\n");
            }
        }
    }
    drawing
}

/// A mark on text: a highlight, an underline or a line through it.
pub fn mark(document: &mut Document, states: &mut States, page: ObjectId, mark: Mark, stretches: &[Corners], colour: [f64; 3], opacity: f64, contents: Option<&str>, common: &Common) -> Outcome<Option<ObjectId>> {
    let Some(around) = bounds(stretches.iter().flatten().copied()) else { return Ok(None) };
    let frame = grown(&around, 1.0);
    let mut entries = annotation(mark.subtype(), &frame, page, opacity, contents, common);
    entries.set("C", colour_object(colour));
    entries.set("QuadPoints", points_object(stretches.iter().flatten().copied()));
    let mut names = Names::own();
    let mut drawing = states.apply(document, &mut names, opacity, mark == Mark::Highlight)?;
    drawing.push_str(&mark_drawing(mark, stretches, colour));
    Ok(Some(finish(document, entries, &frame, drawing, names)))
}

/// The side of the picture of a note, in points.
pub const NOTE_SIDE: f64 = 20.0;

pub(crate) fn note_drawing(frame: &Rect, colour: [f64; 3]) -> String {
    let (x, y) = (frame.x0, frame.y0);
    let dark = colour.map(|part| part * 0.45);
    let mut drawing = paint::fill_colour(colour);
    drawing.push_str(&paint::stroke_colour(dark));
    drawing.push_str("0.8 w 1 J 1 j\n");
    // A sheet with its corner folded over.
    drawing.push_str(&paint::polyline(&[(x + 2.0, y + 2.0), (x + 18.0, y + 2.0), (x + 18.0, y + 13.0), (x + 13.0, y + 18.0), (x + 2.0, y + 18.0)]));
    drawing.push_str("h B\n");
    drawing.push_str(&paint::polyline(&[(x + 18.0, y + 13.0), (x + 13.0, y + 13.0), (x + 13.0, y + 18.0)]));
    drawing.push_str("S\n");
    for (height, length) in [(13.5, 6.5), (10.0, 10.0), (6.5, 10.0)] {
        drawing.push_str(&paint::polyline(&[(x + 5.0, y + height), (x + 5.0 + length, y + height)]));
        drawing.push_str("S\n");
    }
    drawing
}

/// A note: a small sheet on the page that a reader opens to show its text.
pub fn note(document: &mut Document, states: &mut States, page: ObjectId, middle: Point, text: &str, colour: [f64; 3], opacity: f64, common: &Common) -> Outcome<ObjectId> {
    let half = NOTE_SIDE / 2.0;
    let frame = Rect { x0: middle.0 - half, y0: middle.1 - half, x1: middle.0 + half, y1: middle.1 + half };
    let mut entries = annotation("Text", &frame, page, opacity, Some(text), common);
    entries.set("Name", "Note");
    entries.set("C", colour_object(colour));
    // Printed, and neither made larger nor turned with the page.
    entries.set("F", 28);
    let mut names = Names::own();
    let mut drawing = states.apply(document, &mut names, opacity, false)?;
    drawing.push_str(&note_drawing(&frame, colour));
    Ok(finish(document, entries, &frame, drawing, names))
}

/// A comment: text in a box on the page. `lines` is the text as it is to be drawn - one piece
/// of drawing for every line, made by whoever knows the fonts - below `background`.
pub fn comment(document: &mut Document, states: &mut States, page: ObjectId, frame: &Rect, text: &str, size: f64, colour: [f64; 3], background: Option<[f64; 3]>, opacity: f64, lines: String, mut names: Names, common: &Common) -> Outcome<ObjectId> {
    let mut entries = annotation("FreeText", frame, page, opacity, Some(text), common);
    entries.set("DA", Object::string_literal(format!("{} rg /Helv {} Tf", colour.map(n).join(" "), n(size))));
    entries.set("Q", 0);
    entries.set("BS", dictionary! { "W" => 0 });
    if let Some(background) = background {
        entries.set("C", colour_object(background));
    }
    let mut drawing = states.apply(document, &mut names, opacity, false)?;
    if let Some(background) = background {
        drawing.push_str(&paint::fill_colour(background));
        drawing.push_str(&paint::rect_path(frame));
        drawing.push_str("f\n");
    }
    drawing.push_str("q\n");
    drawing.push_str(&paint::rect_path(frame));
    drawing.push_str("W n\nBT\n");
    drawing.push_str(&paint::fill_colour(colour));
    drawing.push_str(&lines);
    drawing.push_str("ET\nQ\n");
    Ok(finish(document, entries, frame, drawing, names))
}

fn border(width: f64) -> Dictionary {
    dictionary! { "W" => real(width) }
}

/// A rectangle or an ellipse as an annotation. Its line lies inside `frame`.
pub fn outline(document: &mut Document, states: &mut States, page: ObjectId, ellipse: bool, frame: &Rect, look: &Look, opacity: f64, contents: Option<&str>, common: &Common) -> Outcome<ObjectId> {
    let mut entries = annotation(if ellipse { "Circle" } else { "Square" }, frame, page, opacity, contents, common);
    entries.set("BS", border(look.width));
    if let Some(stroke) = look.stroke {
        entries.set("C", colour_object(stroke));
    }
    if let Some(fill) = look.fill {
        entries.set("IC", colour_object(fill));
    }
    let mut names = Names::own();
    let mut drawing = states.apply(document, &mut names, opacity, false)?;
    drawing.push_str(&paint::shape(ellipse, frame, look));
    Ok(finish(document, entries, frame, drawing, names))
}

/// A straight line as an annotation, with the head of an arrow at its end if asked.
pub fn line(document: &mut Document, states: &mut States, page: ObjectId, start: Point, end: Point, arrow: bool, colour: [f64; 3], width: f64, opacity: f64, contents: Option<&str>, common: &Common) -> Outcome<ObjectId> {
    let mut reached = vec![start, end];
    if arrow {
        let (_, left, right) = paint::arrow_head(start, end, width);
        reached.extend([left, right]);
    }
    let frame = grown(&bounds(reached).unwrap_or(Rect { x0: start.0, y0: start.1, x1: end.0, y1: end.1 }), width / 2.0 + 1.0);
    let mut entries = annotation("Line", &frame, page, opacity, contents, common);
    entries.set("L", points_object([start, end]));
    entries.set("BS", border(width));
    entries.set("C", colour_object(colour));
    if arrow {
        entries.set("LE", vec![Object::from("None"), Object::from("ClosedArrow")]);
        entries.set("IC", colour_object(colour));
    }
    let mut names = Names::own();
    let mut drawing = states.apply(document, &mut names, opacity, false)?;
    drawing.push_str(&paint::segment(start, end, arrow, colour, width));
    Ok(finish(document, entries, &frame, drawing, names))
}

/// Freehand lines as an annotation.
pub fn ink(document: &mut Document, states: &mut States, page: ObjectId, strokes: &[Vec<Point>], colour: [f64; 3], width: f64, opacity: f64, contents: Option<&str>, common: &Common) -> Outcome<Option<ObjectId>> {
    let Some(around) = bounds(strokes.iter().flatten().copied()) else { return Ok(None) };
    let frame = grown(&around, width / 2.0 + 1.0);
    let mut entries = annotation("Ink", &frame, page, opacity, contents, common);
    entries.set("InkList", Object::Array(strokes.iter().map(|stroke| points_object(stroke.iter().copied())).collect()));
    entries.set("BS", border(width));
    entries.set("C", colour_object(colour));
    let mut names = Names::own();
    let mut drawing = states.apply(document, &mut names, opacity, false)?;
    drawing.push_str(&paint::ink(strokes, colour, width));
    Ok(Some(finish(document, entries, &frame, drawing, names)))
}

// --------------------------------------------------------------------------- annotations of other programs

pub(crate) fn numbers_of(document: &Document, entries: &Dictionary, key: &[u8]) -> Option<Vec<f64>> {
    let (_, list) = document.dereference(entries.get(key).ok()?).ok()?;
    list.as_array().ok()?.iter().map(|part| document.dereference(part).ok().and_then(|(_, part)| number(part))).collect()
}

/// A rectangle an entry of a dictionary gives.
pub fn rect_of(document: &Document, entries: &Dictionary, key: &[u8]) -> Option<Rect> {
    let parts = numbers_of(document, entries, key)?;
    (parts.len() >= 4 && parts.iter().all(|part| part.is_finite())).then(|| Rect::new(parts[0], parts[1], parts[2], parts[3]))
}

/// A colour as an annotation names it: one number for grey, three for red, green and blue,
/// four for the inks of a printer. Nothing for an empty list, which means "no colour".
pub(crate) fn colour_of(document: &Document, entries: &Dictionary, key: &[u8]) -> Option<[f64; 3]> {
    let parts = numbers_of(document, entries, key)?;
    match parts.as_slice() {
        [grey] => Some([*grey; 3]),
        [red, green, blue] => Some([*red, *green, *blue]),
        [cyan, magenta, yellow, black] => Some([(1.0 - cyan) * (1.0 - black), (1.0 - magenta) * (1.0 - black), (1.0 - yellow) * (1.0 - black)]),
        _ => None,
    }
}

fn pairs(numbers: &[f64]) -> Vec<Point> {
    numbers.chunks_exact(2).map(|pair| (pair[0], pair[1])).collect()
}

/// The four corners of a stretch in the order this crate draws them, from four points in
/// whatever order a program wrote them: the two upper ones, then the two lower ones.
fn corners(points: &[Point]) -> Corners {
    let mut sorted = [points[0], points[1], points[2], points[3]];
    sorted.sort_by(|first, second| second.1.total_cmp(&first.1).then(first.0.total_cmp(&second.0)));
    let (mut above, mut below) = ([sorted[0], sorted[1]], [sorted[2], sorted[3]]);
    above.sort_by(|first, second| first.0.total_cmp(&second.0));
    below.sort_by(|first, second| first.0.total_cmp(&second.0));
    [above[0], above[1], below[0], below[1]]
}

/// The picture of an annotation that was written without one, for the kinds whose look
/// follows from what they say about themselves. Nothing for any other annotation: a note, a
/// stamp or a typed comment looks as a reader chooses, and what this engine chooses for the
/// pages it draws is in `looks.rs`.
pub fn picture_for(document: &mut Document, states: &mut States, entries: &Dictionary) -> Outcome<Option<ObjectId>> {
    let Some(frame) = rect_of(document, entries, b"Rect") else { return Ok(None) };
    let subtype = entries.get(b"Subtype").and_then(Object::as_name).unwrap_or_default().to_vec();
    let opacity = entries.get(b"CA").ok().and_then(number).filter(|opacity| opacity.is_finite()).map_or(1.0, |opacity| opacity.clamp(0.0, 1.0));
    let stated_width = document
        .dereference(entries.get(b"BS").unwrap_or(&Object::Null))
        .ok()
        .and_then(|(_, style)| style.as_dict().ok())
        .and_then(|style| style.get(b"W").ok())
        .and_then(number)
        .or_else(|| numbers_of(document, entries, b"Border").and_then(|parts| parts.get(2).copied()));
    let width = stated_width.filter(|width| width.is_finite() && *width >= 0.0).unwrap_or(1.0);
    let colour = colour_of(document, entries, b"C");
    let inside = colour_of(document, entries, b"IC");

    let mut names = Names::own();
    let (marker, drawing) = match subtype.as_slice() {
        b"Highlight" | b"Underline" | b"Squiggly" | b"StrikeOut" => {
            let points = pairs(&numbers_of(document, entries, b"QuadPoints").unwrap_or_default());
            let stretches: Vec<Corners> = points.chunks_exact(4).map(corners).collect();
            if stretches.is_empty() {
                return Ok(None);
            }
            let mark = match subtype.as_slice() {
                b"Highlight" => Mark::Highlight,
                b"StrikeOut" => Mark::StrikeOut,
                _ => Mark::Underline,
            };
            (mark == Mark::Highlight, mark_drawing(mark, &stretches, colour.unwrap_or_else(|| mark.default_colour())))
        }
        b"Square" | b"Circle" => {
            let look = Look { stroke: if width > 0.0 { colour } else { None }, fill: inside, width };
            if look.stroke.is_none() && look.fill.is_none() {
                return Ok(None);
            }
            (false, paint::shape(subtype.as_slice() == b"Circle", &frame, &look))
        }
        b"Line" => {
            let ends = pairs(&numbers_of(document, entries, b"L").unwrap_or_default());
            let [start, end] = ends.as_slice() else { return Ok(None) };
            let arrow = document
                .dereference(entries.get(b"LE").unwrap_or(&Object::Null))
                .ok()
                .and_then(|(_, list)| list.as_array().ok())
                .and_then(|list| list.get(1))
                .and_then(|end| end.as_name().ok())
                .is_some_and(|name| name.ends_with(b"Arrow"));
            let (colour, width) = (colour.unwrap_or([0.0; 3]), width.max(0.1));
            if !arrow {
                (false, paint::segment(*start, *end, false, colour, width))
            } else {
                // The head of an arrow is filled with the colour the annotation names for its
                // inside; one that names none has an outline for a head.
                let (base, left, right) = paint::arrow_head(*start, *end, width);
                let mut drawing = paint::stroke_colour(colour);
                drawing.push_str(&paint::pen(width));
                drawing.push_str(&paint::polyline(&[*start, base]));
                drawing.push_str("S\n");
                drawing.push_str(&inside.map(paint::fill_colour).unwrap_or_default());
                drawing.push_str(&paint::polyline(&[*end, left, right]));
                drawing.push_str(if inside.is_some() { "h B\n" } else { "h S\n" });
                (false, drawing)
            }
        }
        b"Ink" => {
            let Some((_, Object::Array(list))) = entries.get(b"InkList").ok().and_then(|list| document.dereference(list).ok()) else { return Ok(None) };
            let strokes: Vec<Vec<Point>> = list
                .iter()
                .filter_map(|stroke| document.dereference(stroke).ok())
                .filter_map(|(_, stroke)| stroke.as_array().ok())
                .map(|stroke| pairs(&stroke.iter().filter_map(number).collect::<Vec<f64>>()))
                .filter(|stroke| !stroke.is_empty())
                .collect();
            if strokes.is_empty() {
                return Ok(None);
            }
            (false, paint::ink(&strokes, colour.unwrap_or([0.0; 3]), width.max(0.1)))
        }
        b"Polygon" | b"PolyLine" => {
            let corners = pairs(&numbers_of(document, entries, b"Vertices").unwrap_or_default());
            if corners.len() < 2 {
                return Ok(None);
            }
            let closed = subtype.as_slice() == b"Polygon";
            let mut drawing = paint::stroke_colour(colour.unwrap_or([0.0; 3]));
            drawing.push_str(&paint::pen(width.max(0.1)));
            drawing.push_str(&inside.filter(|_| closed).map(paint::fill_colour).unwrap_or_default());
            drawing.push_str(&paint::polyline(&corners));
            drawing.push_str(match (closed, inside.is_some()) {
                (true, true) => "h B\n",
                (true, false) => "h S\n",
                (false, _) => "S\n",
            });
            (false, drawing)
        }
        _ => return Ok(None),
    };
    let mut whole = states.apply(document, &mut names, opacity, marker)?;
    whole.push_str(&drawing);
    Ok(Some(picture(document, &frame, whole, names)))
}

/// Whether an annotation of this kind is given a picture by `picture_for`: its look follows
/// from what it says about itself.
pub fn can_be_drawn(subtype: &[u8]) -> bool {
    matches!(subtype, b"Highlight" | b"Underline" | b"Squiggly" | b"StrikeOut" | b"Square" | b"Circle" | b"Line" | b"Ink" | b"Polygon" | b"PolyLine")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(document: &mut Document) -> ObjectId {
        document.add_object(dictionary! { "Type" => "Page" })
    }

    const NOBODY: Common = Common { author: "", date: None };

    fn drawing_of(document: &Document, annotation: ObjectId) -> String {
        let entries = document.get_dictionary(annotation).unwrap();
        let look = entries.get(b"AP").and_then(Object::as_dict).and_then(|looks| looks.get(b"N")).and_then(Object::as_reference).unwrap();
        String::from_utf8(document.get_object(look).and_then(Object::as_stream).unwrap().get_plain_content().unwrap()).unwrap()
    }

    #[test]
    fn a_highlight_says_where_it_is_and_brings_its_picture() {
        let mut document = Document::with_version("1.7");
        let page = page(&mut document);
        let stretch: Corners = [(100.0, 712.0), (200.0, 712.0), (100.0, 700.0), (200.0, 700.0)];
        let made = mark(&mut document, &mut States::default(), page, Mark::Highlight, &[stretch], [0.0, 0.9, 1.0], 1.0, None, &Common { author: "Reviewer One", date: Some("D:20261203120000Z") }).unwrap().unwrap();
        let entries = document.get_dictionary(made).unwrap();
        assert_eq!(entries.get(b"Subtype").and_then(Object::as_name).unwrap(), b"Highlight");
        assert_eq!(entries.get(b"QuadPoints").and_then(Object::as_array).unwrap().len(), 8);
        assert_eq!(rect_of(&document, entries, b"Rect").unwrap(), Rect { x0: 99.0, y0: 699.0, x1: 201.0, y1: 713.0 });
        assert_eq!(paperloom_core::lopdf::decode_text_string(entries.get(b"T").unwrap()).unwrap(), "Reviewer One");
        assert!(entries.has(b"M") && !entries.has(b"CA"));
        let drawing = drawing_of(&document, made);
        // Darkens what is under it, then one filled stretch.
        assert!(drawing.starts_with("/PlGs1 gs\n0 0.9 1 rg\n100 712 m\n200 712 l\n200 700 l\n100 700 l\nh f\n"), "{drawing}");
    }

    #[test]
    fn lines_under_and_through_text() {
        let mut document = Document::with_version("1.7");
        let page = page(&mut document);
        let stretch: Corners = [(0.0, 12.0), (100.0, 12.0), (0.0, 0.0), (100.0, 0.0)];
        let under = mark(&mut document, &mut States::default(), page, Mark::Underline, &[stretch], [0.0; 3], 1.0, None, &NOBODY).unwrap().unwrap();
        assert!(drawing_of(&document, under).contains("0 1.5 m\n100 1.5 l\nS"), "{}", drawing_of(&document, under));
        let through = mark(&mut document, &mut States::default(), page, Mark::StrikeOut, &[stretch], [0.0; 3], 0.5, None, &NOBODY).unwrap().unwrap();
        assert!(drawing_of(&document, through).contains("0 5.04 m\n100 5.04 l\nS"));
        assert!(document.get_dictionary(through).unwrap().has(b"CA"));
        assert!(mark(&mut document, &mut States::default(), page, Mark::Highlight, &[], [0.0; 3], 1.0, None, &NOBODY).unwrap().is_none());
    }

    #[test]
    fn shapes_lines_and_drawings() {
        let mut document = Document::with_version("1.7");
        let page = page(&mut document);
        let mut states = States::default();
        let frame = Rect { x0: 10.0, y0: 10.0, x1: 110.0, y1: 60.0 };
        let square = outline(&mut document, &mut states, page, false, &frame, &Look { stroke: Some([0.9, 0.15, 0.15]), fill: None, width: 2.0 }, 1.0, None, &NOBODY).unwrap();
        let entries = document.get_dictionary(square).unwrap();
        assert_eq!(entries.get(b"Subtype").and_then(Object::as_name).unwrap(), b"Square");
        assert_eq!(entries.get(b"BS").and_then(Object::as_dict).and_then(|style| style.get(b"W")).ok().and_then(number), Some(2.0));
        assert_eq!(rect_of(&document, entries, b"Rect").unwrap(), frame);

        let arrow = line(&mut document, &mut states, page, (0.0, 0.0), (100.0, 0.0), true, [0.0; 3], 2.0, 1.0, None, &NOBODY).unwrap();
        let entries = document.get_dictionary(arrow).unwrap();
        assert_eq!(entries.get(b"LE").and_then(Object::as_array).unwrap()[1].as_name().unwrap(), b"ClosedArrow");
        // The head reaches 3.78 to either side of the line; the frame has room for it.
        let frame = rect_of(&document, entries, b"Rect").unwrap();
        assert!((frame.x0 + 2.0).abs() < 1e-4 && (frame.y0 + 5.78).abs() < 1e-4 && (frame.x1 - 102.0).abs() < 1e-4 && (frame.y1 - 5.78).abs() < 1e-4, "{frame:?}");

        let drawn = ink(&mut document, &mut states, page, &[vec![(1.0, 1.0), (5.0, 9.0)], vec![(20.0, 20.0)]], [0.0; 3], 2.5, 1.0, None, &NOBODY).unwrap().unwrap();
        assert_eq!(document.get_dictionary(drawn).unwrap().get(b"InkList").and_then(Object::as_array).unwrap().len(), 2);
        assert!(ink(&mut document, &mut states, page, &[], [0.0; 3], 2.5, 1.0, None, &NOBODY).unwrap().is_none());
    }

    #[test]
    fn a_note_is_a_small_sheet_around_its_place() {
        let mut document = Document::with_version("1.7");
        let page = page(&mut document);
        let made = note(&mut document, &mut States::default(), page, (300.0, 500.0), "Check totals", [1.0, 0.6, 0.0], 1.0, &NOBODY).unwrap();
        let entries = document.get_dictionary(made).unwrap();
        assert_eq!(rect_of(&document, entries, b"Rect").unwrap(), Rect { x0: 290.0, y0: 490.0, x1: 310.0, y1: 510.0 });
        assert_eq!(paperloom_core::lopdf::decode_text_string(entries.get(b"Contents").unwrap()).unwrap(), "Check totals");
        assert_eq!(entries.get(b"Name").and_then(Object::as_name).unwrap(), b"Note");
    }

    #[test]
    fn annotations_are_added_to_the_list_of_their_page() {
        let mut document = Document::with_version("1.7");
        let kept = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Link" });
        let list = document.add_object(Object::Array(vec![Object::Reference(kept)]));
        let page = document.add_object(dictionary! { "Type" => "Page", "Annots" => list });
        let added = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Text" });
        attach(&mut document, page, &[added]).unwrap();
        assert_eq!(listed(&document, page), vec![Object::Reference(kept), Object::Reference(added)]);
    }

    #[test]
    fn an_annotation_without_a_picture_gets_one_where_its_look_is_known() {
        let mut document = Document::with_version("1.7");
        let mut states = States::default();
        // The corners in the order the standard names them: lower left, lower right, upper right, upper left.
        let highlight = dictionary! {
            "Subtype" => "Highlight",
            "Rect" => vec![real(100.0), real(700.0), real(200.0), real(712.0)],
            "QuadPoints" => vec![real(100.0), real(700.0), real(200.0), real(700.0), real(200.0), real(712.0), real(100.0), real(712.0)],
            "C" => vec![real(1.0), real(1.0), real(0.0)],
        };
        let look = picture_for(&mut document, &mut states, &highlight).unwrap().unwrap();
        let drawing = String::from_utf8(document.get_object(look).and_then(Object::as_stream).unwrap().get_plain_content().unwrap()).unwrap();
        assert!(drawing.contains("100 712 m\n200 712 l\n200 700 l\n100 700 l\nh f"), "{drawing}");
        let stamp = dictionary! { "Subtype" => "Stamp", "Rect" => vec![real(0.0), real(0.0), real(10.0), real(10.0)] };
        assert!(picture_for(&mut document, &mut states, &stamp).unwrap().is_none());
        let circle = dictionary! { "Subtype" => "Circle", "Rect" => vec![real(0.0), real(0.0), real(10.0), real(10.0)], "C" => vec![real(0.5)] };
        assert!(picture_for(&mut document, &mut states, &circle).unwrap().is_some());
    }
}
