//! The tools of the editor: elements that a visitor placed on the pages of one PDF.
//!
//! Eight tools share this code - Edit PDF, Add text, Add images, Add shapes, Add signatures,
//! Highlight text, Draw on PDF and Add annotations. They differ in the kinds of element they
//! take, and in one more thing: Add annotations makes shapes and drawings remarks on the page
//! (annotations, which a reader can list, answer and remove), the others make them part of it.
//!
//! A page that gets an element is turned upright first (it looks as before), so that what is
//! added stands as the page is read. A page that gets nothing is not touched.

use std::collections::{BTreeMap, BTreeSet};

use paperloom_core::images::{check_frames, image_object, inspect_jpeg, jpeg_object, placement, RasterFrame, MAX_PIXELS};
use paperloom_core::lopdf::{Dictionary, Document, ObjectId};
use paperloom_core::options::{as_text, find, opt_bool, opt_str, Options};
use paperloom_core::pages::{add_layers, make_upright, Rect, Shared};
use paperloom_core::session::{Context, Picture};
use paperloom_core::text::{ExtraFont, Face, Family};
use paperloom_core::tools::{Each, File};
use paperloom_core::{EngineError, Outcome, Value};

use crate::annotations::{self, Common, Corners, Mark};
use crate::elements::{truthy, Element, Frame, MAX_ELEMENTS, MAX_TEXT};
use crate::letters::{Inked, Letters};
use crate::marks::{box_quad, box_quads, find as find_phrase, is_mark, Area, Quad, Reader, TextLine};
use crate::paint::{self, n, Look, Names, Point, States};
use crate::{cannot_see_pages, unreadable_picture};

struct Editor {
    name: &'static str,
    /// What is put after the name of the file.
    suffix: &'static str,
    /// The kinds of element the tool takes.
    kinds: &'static [&'static str],
}

const EDITORS: [Editor; 8] = [
    Editor { name: "edit-pdf", suffix: "-edited", kinds: &["text", "image", "rect", "ellipse", "line", "arrow", "ink", "highlight", "underline", "strikeout", "note", "erase"] },
    Editor { name: "add-text", suffix: "-text", kinds: &["text"] },
    Editor { name: "add-images", suffix: "-images", kinds: &["image"] },
    Editor { name: "add-shapes", suffix: "-shapes", kinds: &["rect", "ellipse", "line", "arrow"] },
    Editor { name: "add-signatures", suffix: "-signed", kinds: &["image", "text"] },
    Editor { name: "highlight-text", suffix: "-highlighted", kinds: &["highlight", "underline", "strikeout"] },
    Editor { name: "draw-on-pdf", suffix: "-drawing", kinds: &["ink"] },
    Editor { name: "add-annotations", suffix: "-annotated", kinds: &["note", "comment", "highlight", "underline", "strikeout", "rect", "ellipse", "line", "arrow", "ink"] },
];

pub fn is_editor(tool: &str) -> bool {
    EDITORS.iter().any(|editor| editor.name == tool)
}

/// The kind of element that takes out what lies under it.
pub const ERASE: &str = "erase";
/// An area that is narrower or lower than this many points is no area.
const SMALLEST_AREA: f64 = 0.5;

/// A phrase is marked wherever it stands, at most this many times in a document.
const MAX_MATCHES: usize = 20_000;
/// So many phrases at most are looked for.
const MAX_SEARCHES: usize = 50;
/// A note, a comment or the text of a remark is at most this long.
const MAX_REMARK: usize = 5000;

/// The face a comment is written in.
const COMMENT_FACE: Face = Face { family: Family::Sans, bold: false, italic: false };

/// How far the letters of a family reach above and below their baseline, as a browser lays
/// them out: the editor shows a text box with these, and the text is put where it was shown.
pub(crate) fn metrics(family: Family) -> (f64, f64) {
    match family {
        Family::Sans => (0.905, 0.212),
        Family::Serif => (0.891, 0.216),
        Family::Mono => (0.833, 0.300),
    }
}

fn face_of(element: &Element) -> Face {
    let family = match element.get("fontFamily") {
        Some(Value::Text(family)) if family == "serif" => Family::Serif,
        Some(Value::Text(family)) if family == "mono" => Family::Mono,
        _ => Family::Sans,
    };
    Face { family, bold: element.truthy("bold"), italic: element.truthy("italic") }
}

fn first_characters(text: &str, most: usize) -> String {
    text.chars().take(most).collect()
}

/// A picture that was given for elements, as it came.
enum Asset {
    Jpeg { bytes: Vec<u8>, orientation: u8 },
    Frame(RasterFrame),
}

/// A picture of the job: as it came, until the first element shows it; then where it is in the
/// document, and how it has to be turned.
struct Stored {
    asset: Option<Asset>,
    placed: Option<(ObjectId, u8)>,
}

struct Search {
    phrase: String,
    mark: Mark,
    colour: [f64; 3],
}

/// What is shared by everything that is put into one document.
#[derive(Default)]
struct Work {
    shared: Shared,
    states: States,
    inked: Inked,
}

pub struct Edit {
    editor: &'static Editor,
    elements: Vec<Vec<(String, Value)>>,
    searches: Vec<Search>,
    /// The job named phrases to look for, whether or not any of them was usable.
    searches_given: bool,
    author: String,
    date: Option<String>,
    /// Make the annotations part of the page when they are all there.
    flatten: bool,
    /// What is erased takes with it every drawing it touches, not only those it covers.
    strict: bool,
    letters: Letters,
    wanted: BTreeSet<String>,
    pictures: BTreeMap<String, Stored>,
    /// How many elements of each kind were put on a page.
    counts: Vec<(String, usize)>,
    matches: usize,
    pages: usize,
}

fn invalid_list() -> EngineError {
    EngineError::invalid("The list of elements is not valid.")
}

/// A date as PDF writes it - `D:20261203142500+01'00'` - or nothing for anything else.
fn pdf_date(text: &str) -> Option<String> {
    let digits = text.strip_prefix("D:")?;
    let (moment, zone) = digits.split_at_checked(14)?;
    let zone_fits = zone.is_empty()
        || zone == "Z"
        || (zone.len() == 7 && matches!(zone.as_bytes()[0], b'+' | b'-') && zone.as_bytes()[3] == b'\'' && zone.as_bytes()[6] == b'\'' && zone.bytes().enumerate().all(|(place, byte)| matches!(place, 0 | 3 | 6) || byte.is_ascii_digit()));
    (moment.bytes().all(|byte| byte.is_ascii_digit()) && zone_fits).then(|| text.to_string())
}

impl Edit {
    pub fn new(tool: &str, options: &Options) -> Outcome<Self> {
        let editor = EDITORS.iter().find(|editor| editor.name == tool).ok_or_else(|| EngineError::internal(format!("“{tool}” is not a tool of the editor")))?;
        let given: &[Value] = match find(options, "elements") {
            Some(Value::List(items)) => items,
            value if truthy(value) => return Err(invalid_list()),
            _ => &[],
        };
        if given.len() > MAX_ELEMENTS {
            return Err(EngineError::new("LIMIT_EXCEEDED", format!("A document can hold at most {MAX_ELEMENTS} added elements per task.")));
        }
        let mut letters = Letters::default();
        let mut wanted = BTreeSet::new();
        let mut elements = Vec::with_capacity(given.len());
        for item in given {
            let Value::Map(entries) = item else { return Err(invalid_list()) };
            let element = Element(entries);
            let kind = element.kind();
            if !editor.kinds.contains(&kind.as_str()) {
                return Err(EngineError::invalid(format!("“{kind}” elements are not supported by this tool.")));
            }
            match kind.as_str() {
                "text" => {
                    let text = element.text("text");
                    if text.chars().count() > MAX_TEXT {
                        return Err(EngineError::new("LIMIT_EXCEEDED", "A text box is too long."));
                    }
                    letters.add(face_of(&element), &text);
                }
                "comment" => letters.add(COMMENT_FACE, &element.text("text")),
                "image" if element.truthy("asset") => {
                    wanted.insert(element.text("asset"));
                }
                _ => {}
            }
            elements.push(entries.clone());
        }

        let author = opt_str(options, "author", "", None, 80)?.trim().to_string();
        let (searches, searches_given) = if editor.name == "highlight-text" { read_searches(options)? } else { (Vec::new(), false) };
        let remarks = editor.name == "add-annotations" || editor.name == "highlight-text";
        Ok(Self {
            editor,
            elements,
            searches,
            searches_given,
            author,
            date: pdf_date(&opt_str(options, "now", "", None, 40).unwrap_or_default()),
            flatten: remarks && opt_bool(options, "flatten", false),
            strict: opt_bool(options, "strictGraphics", false),
            letters,
            wanted,
            pictures: BTreeMap::new(),
            counts: Vec::new(),
            matches: 0,
            pages: 0,
        })
    }

    pub fn suffix(&self) -> &'static str {
        self.editor.suffix
    }

    /// Whether this job has marks that follow the text of the pages, or takes something out
    /// of a page: both need someone who reads the pages.
    pub fn needs_reader(&self) -> bool {
        !self.searches.is_empty()
            || self.elements.iter().any(|entries| {
                let kind = Element(entries).kind();
                is_mark(&kind) || kind == ERASE
            })
    }

    pub fn font_wanted(&self) -> Option<(&'static str, String)> {
        self.letters.wanted()
    }

    pub fn font(&mut self, font: Option<ExtraFont>) {
        self.letters.font(font);
    }

    /// Take a picture that elements show. One that no element names is let go at once.
    pub fn asset(&mut self, key: &str, name: &str, picture: Picture) -> Outcome<()> {
        if !self.wanted.contains(key) {
            return Ok(());
        }
        let asset = match picture {
            Picture::Jpeg(bytes) => {
                let info = inspect_jpeg(&bytes).map_err(|_| unreadable_picture(name))?;
                if u64::from(info.width) * u64::from(info.height) > MAX_PIXELS {
                    return Err(unreadable_picture(name));
                }
                Asset::Jpeg { bytes, orientation: info.orientation }
            }
            Picture::Frames(frames) => {
                check_frames(name, 0, &frames).map_err(|_| unreadable_picture(name))?;
                // Of a picture that moves, the first frame.
                Asset::Frame(frames.into_iter().next().ok_or_else(|| unreadable_picture(name))?)
            }
        };
        self.pictures.insert(key.to_string(), Stored { asset: Some(asset), placed: None });
        Ok(())
    }

    /// Put the elements on the pages of the file. `reader` reads the text of its pages, for the
    /// marks that follow it; a job without such marks needs none.
    pub fn change(&mut self, cx: &mut Context, file: &mut File, mut reader: Option<&mut dyn Reader>) -> Outcome<Option<Vec<(String, Value)>>> {
        self.letters.tell(cx);
        let pages = file.opened.pages.clone();
        self.pages = pages.len();
        // This tool works on one file: what it was given is used up here.
        let elements = std::mem::take(&mut self.elements);
        let searches = std::mem::take(&mut self.searches);
        let (author, date) = (self.author.clone(), self.date.clone());
        let common = Common { author: &author, date: date.as_deref() };
        let remarks_only = self.editor.name == "add-annotations";

        let mut by_page: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        for (position, entries) in elements.iter().enumerate() {
            let number = Element(entries).page();
            if number < 1 || number as u64 > pages.len() as u64 {
                return Err(EngineError::invalid(format!("An element refers to page {number}, which does not exist.")));
            }
            by_page.entry(number as usize - 1).or_default().push(position);
        }

        let total = elements.len().max(1);
        let mut done = 0;
        let mut work = Work::default();
        for (index, &page) in pages.iter().enumerate() {
            let here: &[usize] = by_page.get(&index).map_or(&[], Vec::as_slice);
            let reads = !searches.is_empty() || here.iter().any(|&position| is_mark(&Element(&elements[position]).kind()));
            if here.is_empty() && !reads {
                continue;
            }
            let lines: Vec<TextLine> = if reads { reader.as_deref_mut().ok_or_else(|| cannot_see_pages("Marking the text of a page"))?.lines(index)? } else { Vec::new() };
            let found: Vec<(usize, Vec<Quad>)> = searches
                .iter()
                .enumerate()
                .filter_map(|(position, search)| {
                    let quads = find_phrase(&lines, &search.phrase);
                    (!quads.is_empty()).then_some((position, quads))
                })
                .collect();
            if here.is_empty() && found.is_empty() {
                continue;
            }

            let document = file.document();
            make_upright(document, &mut work.shared, page)?;
            let frame = Frame::of(document, page);

            // What is taken out goes first: everything else is put on the page that is left.
            let mut areas: Vec<Area> = Vec::new();
            for &position in here {
                let element = Element(&elements[position]);
                if element.kind() != ERASE {
                    continue;
                }
                let (left, top, right, bottom) = frame.shown_rect(&element)?;
                // "fill" where the element has that entry, else "color"; white when neither says anything.
                let named = element.0.iter().any(|(name, _)| name == "fill");
                let fill = element.colour(if named { "fill" } else { "color" }, Some([1.0, 1.0, 1.0]))?;
                if right - left >= SMALLEST_AREA && bottom - top >= SMALLEST_AREA {
                    areas.push(Area { left, top, right, bottom, fill });
                }
            }
            if !areas.is_empty() {
                reader.as_deref_mut().ok_or_else(|| cannot_see_pages("Erasing content"))?.erase(cx, document, index, page, &areas, self.strict)?;
                match self.counts.iter_mut().find(|(known, _)| known == ERASE) {
                    Some((_, count)) => *count += areas.len(),
                    None => self.counts.push((ERASE.to_string(), areas.len())),
                }
            }

            let mut names = Names::Page(page);
            let mut drawing = String::new();
            let mut remarks: Vec<ObjectId> = Vec::new();

            for &position in here {
                let element = Element(&elements[position]);
                let kind = element.kind();
                if kind == ERASE {
                    done += 1;
                    continue;
                }
                let placed = match kind.as_str() {
                    "text" => draw_text(document, &mut names, &self.letters, &mut work, &frame, &element, &mut drawing)?,
                    "image" => draw_image(document, &mut names, &mut work.states, &mut self.pictures, &frame, &element, &mut drawing)?,
                    "note" => add_note(document, &mut work.states, page, &frame, &element, &common, &mut remarks)?,
                    "comment" => add_comment(document, &self.letters, &mut work, page, &frame, &element, &common, &mut remarks)?,
                    mark if is_mark(mark) => add_mark(document, &mut work.states, page, &frame, &element, &lines, &common, &mut remarks)?,
                    _ if remarks_only => add_shape(document, &mut work.states, page, &frame, &element, &kind, &common, &mut remarks)?,
                    _ => draw_shape(document, &mut names, &mut work.states, &frame, &element, &kind, &mut drawing)?,
                };
                if placed {
                    match self.counts.iter_mut().find(|(known, _)| *known == kind) {
                        Some((_, count)) => *count += 1,
                        None => self.counts.push((kind, 1)),
                    }
                }
                done += 1;
                if done % 25 == 0 {
                    cx.progress(0.8 * done as f64 / total as f64, &format!("Applying change {done} of {total}"));
                }
            }

            for (position, quads) in found {
                let search = &searches[position];
                let stretches: Vec<Corners> = quads.iter().map(|quad| quad.map(|(x, y)| frame.from_shown(x, y))).collect();
                self.matches += stretches.len();
                if self.matches > MAX_MATCHES {
                    return Err(EngineError::new("LIMIT_EXCEEDED", "Too many matches. Use a more specific search phrase."));
                }
                remarks.extend(annotations::mark(document, &mut work.states, page, search.mark, &stretches, search.colour, 1.0, None, &common)?);
            }
            if !searches.is_empty() && index % 10 == 0 {
                cx.progress(0.8 * (index + 1) as f64 / pages.len() as f64, &format!("Searching page {} of {}", index + 1, pages.len()));
            }

            if !drawing.is_empty() {
                let stream = document.add_object(paint::stream(Dictionary::new(), format!("q\n{drawing}Q").into_bytes()));
                add_layers(document, &mut work.shared, page, None, Some(stream))?;
            }
            annotations::attach(document, page, &remarks)?;
        }

        if self.applied() == 0 {
            return Err(EngineError::new(
                "NOTHING_TO_DO",
                if self.editor.name == "highlight-text" && self.searches_given {
                    "The search text was not found in this document, so nothing was highlighted."
                } else {
                    "Nothing was added to the document yet. Place at least one element on a page first."
                },
            ));
        }
        if self.flatten {
            crate::bake::bake(file.document(), &pages, true, false)?;
            cx.note("Annotations were flattened into the page and can no longer be edited or removed.");
        }
        cx.progress(0.9, "Writing the PDF");
        Ok(Some(Vec::new()))
    }

    fn applied(&self) -> usize {
        self.counts.iter().map(|(_, count)| count).sum::<usize>() + self.matches
    }

    pub fn end(&mut self) -> Vec<(String, Value)> {
        vec![
            ("pages".to_string(), Value::from(self.pages)),
            ("elements".to_string(), Value::Map(self.counts.iter().map(|(kind, count)| (kind.clone(), Value::from(*count))).collect())),
            ("searchMatches".to_string(), Value::from(self.matches)),
            ("applied".to_string(), Value::from(self.applied())),
        ]
    }
}

/// The phrases of Highlight text that are to be marked wherever they stand.
fn read_searches(options: &Options) -> Outcome<(Vec<Search>, bool)> {
    let given: &[Value] = match find(options, "searches") {
        Some(Value::List(items)) => items,
        value if truthy(value) => return Err(EngineError::invalid("The search list is not valid.")),
        _ => &[],
    };
    let default = Mark::Highlight.default_colour();
    let mut searches = Vec::new();
    for item in given.iter().take(MAX_SEARCHES) {
        let (phrase, mark, colour) = match item {
            Value::Map(entries) => {
                let element = Element(entries);
                (element.text("text"), Mark::of(&element.text("type")).unwrap_or(Mark::Highlight), element.colour("color", Some(default))?.unwrap_or(default))
            }
            other if truthy(Some(other)) => (as_text(other), Mark::Highlight, default),
            _ => continue,
        };
        let phrase = phrase.trim();
        if phrase.chars().count() < 2 {
            continue;
        }
        searches.push(Search { phrase: first_characters(phrase, 200), mark, colour });
    }
    Ok((searches, !given.is_empty()))
}

// --------------------------------------------------------------------------- on the page

fn draw_text(document: &mut Document, names: &mut Names, letters: &Letters, work: &mut Work, frame: &Frame, element: &Element, drawing: &mut String) -> Outcome<bool> {
    let text = element.text("text").replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = text.split('\n').collect();
    if lines.iter().all(|line| line.trim().is_empty()) {
        return Ok(false);
    }
    let face = face_of(element);
    let size = element.number("fontSize", 14.0, 2.0, 600.0)?;
    let line_height = element.number("lineHeight", 1.2, 0.8, 3.0)?;
    let opacity = element.opacity()?;
    let colour = element.colour("color", Some([0.0; 3]))?.unwrap_or([0.0; 3]);
    let align = match element.get("align") {
        Some(Value::Text(align)) if align == "center" => 1,
        Some(Value::Text(align)) if align == "right" => 2,
        _ => 0,
    };
    let (x, y) = element.point("x", "y")?;
    let (left, top) = frame.at(x, y);
    let (index, fonts) = letters.fonts(face).ok_or_else(|| EngineError::internal("a face of the text was not announced"))?;
    let widths: Vec<f64> = lines.iter().map(|line| fonts.width(line, size)).collect();
    let widest = widths.iter().copied().fold(0.0, f64::max);
    let block = if align == 0 { widest } else { widest.max(element.number("w", 0.0, 0.0, 2.0)? * frame.width) };

    if let Some(background) = element.colour("background", None)? {
        let padding = size * 0.15;
        // Behind the whole block: text that is centred or set to the right moves inside it.
        let behind = Rect { x0: left - padding, y0: top - lines.len() as f64 * size * line_height - padding, x1: left + block + padding, y1: top + padding };
        drawing.push_str(&paint::fill_colour(background));
        drawing.push_str(&paint::rect_path(&behind));
        drawing.push_str("f\n");
    }

    let (ascent, descent) = metrics(face.family);
    let first = ((line_height - (ascent + descent)) / 2.0 + ascent) * size;
    let mut written = work.states.apply(document, names, opacity, false)?;
    written.push_str(&paint::fill_colour(colour));
    written.push_str("BT\n");
    for (row, line) in lines.iter().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let shift = match align {
            1 => (block - widths[row]) / 2.0,
            2 => block - widths[row],
            _ => 0.0,
        };
        written.push_str(&paint::text_line(document, names, fonts, work.inked.of(index), line, size, left + shift, top - first - row as f64 * size * line_height)?);
    }
    written.push_str("ET\n");
    drawing.push_str(&format!("q\n{written}Q\n"));
    Ok(true)
}

fn draw_image(document: &mut Document, names: &mut Names, states: &mut States, pictures: &mut BTreeMap<String, Stored>, frame: &Frame, element: &Element, drawing: &mut String) -> Outcome<bool> {
    let area = frame.rect(element)?;
    if area.is_empty() || area.width() < 1.0 || area.height() < 1.0 {
        return Ok(false);
    }
    let opacity = element.opacity()?;
    if !element.truthy("asset") {
        return Err(EngineError::invalid("An image element has no image data."));
    }
    let stored = pictures.get_mut(&element.text("asset")).ok_or_else(|| EngineError::invalid("An image element refers to a file that is not part of the task."))?;
    // A picture goes into the document once, however many elements show it.
    let (image, orientation) = match (stored.placed, stored.asset.take()) {
        (Some(placed), _) => placed,
        (None, Some(Asset::Jpeg { bytes, orientation })) => (jpeg_object(document, bytes).ok_or_else(|| unreadable_picture("image"))?.0, orientation),
        (None, Some(Asset::Frame(picture))) => (image_object(document, picture), 1),
        (None, None) => return Err(EngineError::internal("a picture of the job is gone")),
    };
    stored.placed = Some((image, orientation));
    let name = names.name(document, "XObject", "PlIm", image)?;
    let matrix = placement(orientation, area.x0, area.y0, area.width(), area.height());
    drawing.push_str("q\n");
    drawing.push_str(&states.apply(document, names, opacity, false)?);
    drawing.push_str(&format!("{} cm /{name} Do\nQ\n", matrix.map(n).join(" ")));
    Ok(true)
}

/// The colour and width of the line of a shape that becomes part of the page.
fn line_of(element: &Element, default_width: f64, widest: f64) -> Outcome<(Option<[f64; 3]>, f64)> {
    Ok((element.stroke([0.0; 3])?, element.number("strokeWidth", default_width, 0.1, widest)?))
}

fn segment_of(frame: &Frame, element: &Element) -> Outcome<Option<(Point, Point)>> {
    let (x1, y1) = element.point("x1", "y1")?;
    let (x2, y2) = element.point("x2", "y2")?;
    let (start, end) = (frame.at(x1, y1), frame.at(x2, y2));
    Ok(((end.0 - start.0).hypot(end.1 - start.1) >= 0.5).then_some((start, end)))
}

fn strokes_of(frame: &Frame, element: &Element) -> Outcome<Vec<Vec<Point>>> {
    Ok(element.strokes()?.into_iter().map(|stroke| stroke.into_iter().map(|(x, y)| frame.at(x, y)).collect()).collect())
}

/// A rectangle, an ellipse, a line, an arrow or a freehand drawing as part of the page.
fn draw_shape(document: &mut Document, names: &mut Names, states: &mut States, frame: &Frame, element: &Element, kind: &str, drawing: &mut String) -> Outcome<bool> {
    let opacity = element.opacity()?;
    let shape = match kind {
        "rect" | "ellipse" => {
            let area = frame.rect(element)?;
            if area.is_empty() {
                return Ok(false);
            }
            let (stroke, width) = line_of(element, 2.0, 80.0)?;
            let fill = element.colour("fill", None)?;
            if stroke.is_none() && fill.is_none() {
                return Ok(false);
            }
            paint::shape(kind == "ellipse", &area, &Look { stroke, fill, width })
        }
        "line" | "arrow" => {
            let Some((start, end)) = segment_of(frame, element)? else { return Ok(false) };
            let (stroke, width) = line_of(element, 2.0, 80.0)?;
            paint::segment(start, end, kind == "arrow", stroke.unwrap_or([0.0; 3]), width)
        }
        _ => {
            let strokes = strokes_of(frame, element)?;
            if strokes.is_empty() {
                return Ok(false);
            }
            let (stroke, width) = line_of(element, 2.5, 80.0)?;
            paint::ink(&strokes, stroke.unwrap_or([0.0; 3]), width)
        }
    };
    drawing.push_str("q\n");
    drawing.push_str(&states.apply(document, names, opacity, false)?);
    drawing.push_str(&shape);
    drawing.push_str("Q\n");
    Ok(true)
}

// --------------------------------------------------------------------------- remarks on the page

/// What an element says in words, for the remark it becomes.
fn remark_of(element: &Element) -> Option<String> {
    let text = element.text("text");
    (!text.is_empty()).then(|| first_characters(&text, MAX_REMARK))
}

fn add_mark(document: &mut Document, states: &mut States, page: ObjectId, frame: &Frame, element: &Element, lines: &[TextLine], common: &Common, remarks: &mut Vec<ObjectId>) -> Outcome<bool> {
    let Some(mark) = Mark::of(&element.kind()) else { return Ok(false) };
    if frame.rect(element)?.is_empty() {
        return Ok(false);
    }
    let dragged = frame.shown_rect(element)?;
    // The mark hugs the text under the box; a box over no text is marked as it was drawn.
    let mut quads = box_quads(lines, dragged);
    if quads.is_empty() {
        quads.push(box_quad(dragged));
    }
    let stretches: Vec<Corners> = quads.iter().map(|quad| quad.map(|(x, y)| frame.from_shown(x, y))).collect();
    let colour = element.colour("color", Some(mark.default_colour()))?.unwrap_or_else(|| mark.default_colour());
    let made = annotations::mark(document, states, page, mark, &stretches, colour, element.opacity()?, remark_of(element).as_deref(), common)?;
    remarks.extend(made);
    Ok(made.is_some())
}

fn add_note(document: &mut Document, states: &mut States, page: ObjectId, frame: &Frame, element: &Element, common: &Common, remarks: &mut Vec<ObjectId>) -> Outcome<bool> {
    let text = element.text("text");
    let text = text.trim();
    if text.is_empty() {
        return Ok(false);
    }
    const YELLOW: [f64; 3] = [1.0, 0.82, 0.2];
    let (x, y) = element.point("x", "y")?;
    let colour = element.colour("color", Some(YELLOW))?.unwrap_or(YELLOW);
    remarks.push(annotations::note(document, states, page, frame.at(x, y), &first_characters(text, MAX_REMARK), colour, element.opacity()?, common)?);
    Ok(true)
}

fn add_comment(document: &mut Document, letters: &Letters, work: &mut Work, page: ObjectId, frame: &Frame, element: &Element, common: &Common, remarks: &mut Vec<ObjectId>) -> Outcome<bool> {
    let text = element.text("text");
    let text = first_characters(text.trim(), MAX_REMARK);
    let area = frame.rect(element)?;
    if text.is_empty() || area.is_empty() {
        return Ok(false);
    }
    const DARK: [f64; 3] = [0.1, 0.1, 0.1];
    const PAPER: [f64; 3] = [1.0, 0.97, 0.75];
    /// Between the edge of the box and the text, as the editor shows it.
    const PADDING: f64 = 2.0;
    /// From one line to the next, as a part of the font size.
    const LEADING: f64 = 1.25;
    let size = element.number("fontSize", 11.0, 4.0, 72.0)?;
    let colour = element.colour("color", Some(DARK))?.unwrap_or(DARK);
    let background = element.colour("fill", Some(PAPER))?;
    let (index, fonts) = letters.fonts(COMMENT_FACE).ok_or_else(|| EngineError::internal("the face of the comments was not announced"))?;

    let (ascent, descent) = metrics(COMMENT_FACE.family);
    let first = area.y1 - PADDING - ((LEADING - (ascent + descent)) / 2.0 + ascent) * size;
    let mut names = Names::own();
    let mut lines = String::new();
    for (row, line) in paint::wrap(fonts, &text, size, (area.width() - 2.0 * PADDING).max(size)).iter().enumerate() {
        if !line.trim().is_empty() {
            lines.push_str(&paint::text_line(document, &mut names, fonts, work.inked.of(index), line, size, area.x0 + PADDING, first - row as f64 * size * LEADING)?);
        }
    }
    remarks.push(annotations::comment(document, &mut work.states, page, &area, &text, size, colour, background, element.opacity()?, lines, names, common)?);
    Ok(true)
}

/// A rectangle, an ellipse, a line, an arrow or a freehand drawing as a remark on the page.
fn add_shape(document: &mut Document, states: &mut States, page: ObjectId, frame: &Frame, element: &Element, kind: &str, common: &Common, remarks: &mut Vec<ObjectId>) -> Outcome<bool> {
    const RED: [f64; 3] = [0.9, 0.15, 0.15];
    let stroke = element.stroke(RED)?.unwrap_or(RED);
    let opacity = element.opacity()?;
    let remark = remark_of(element);
    let made = match kind {
        "rect" | "ellipse" => {
            let area = frame.rect(element)?;
            if area.is_empty() {
                return Ok(false);
            }
            let look = Look { stroke: Some(stroke), fill: element.colour("fill", None)?, width: element.number("strokeWidth", 2.0, 0.1, 40.0)? };
            Some(annotations::outline(document, states, page, kind == "ellipse", &area, &look, opacity, remark.as_deref(), common)?)
        }
        "line" | "arrow" => {
            let Some((start, end)) = segment_of(frame, element)? else { return Ok(false) };
            let width = element.number("strokeWidth", 2.0, 0.1, 40.0)?;
            Some(annotations::line(document, states, page, start, end, kind == "arrow", stroke, width, opacity, remark.as_deref(), common)?)
        }
        _ => {
            let strokes = strokes_of(frame, element)?;
            let width = element.number("strokeWidth", 2.5, 0.1, 40.0)?;
            annotations::ink(document, states, page, &strokes, stroke, width, opacity, remark.as_deref(), common)?
        }
    };
    remarks.extend(made);
    Ok(made.is_some())
}

/// The editor as a tool of its own: for jobs without marks that follow the text.
pub struct Alone(Edit);

impl Alone {
    pub fn new(edit: Edit) -> Self {
        Self(edit)
    }
}

impl Each for Alone {
    fn suffix(&self) -> &'static str {
        self.0.suffix()
    }

    fn change(&mut self, cx: &mut Context, file: &mut File) -> Outcome<Option<Vec<(String, Value)>>> {
        self.0.change(cx, file, None)
    }

    fn asset(&mut self, _cx: &mut Context, key: &str, name: &str, picture: Picture) -> Outcome<()> {
        self.0.asset(key, name, picture)
    }

    fn font_wanted(&self) -> Option<(&'static str, String)> {
        self.0.font_wanted()
    }

    fn font(&mut self, font: Option<ExtraFont>) {
        self.0.font(font);
    }

    fn end(&mut self, _cx: &mut Context, _files: usize) -> Outcome<Vec<(String, Value)>> {
        Ok(self.0.end())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(entries: Vec<(&str, Value)>) -> Vec<(String, Value)> {
        entries.into_iter().map(|(key, value)| (key.to_string(), value)).collect()
    }

    fn element(entries: Vec<(&str, Value)>) -> Value {
        Value::Map(options(entries))
    }

    #[test]
    fn every_tool_takes_its_own_kinds_of_element() {
        let rect = || element(vec![("type", Value::from("rect")), ("page", Value::Int(1))]);
        assert!(Edit::new("add-shapes", &options(vec![("elements", Value::List(vec![rect()]))])).is_ok());
        let refused = Edit::new("add-text", &options(vec![("elements", Value::List(vec![rect()]))])).err().unwrap();
        assert_eq!((refused.code, refused.message.as_str()), ("INVALID_OPTIONS", "“rect” elements are not supported by this tool."));
        let nameless = Edit::new("add-text", &options(vec![("elements", Value::List(vec![element(vec![])]))])).err().unwrap();
        assert_eq!(nameless.message, "“None” elements are not supported by this tool.");
        assert_eq!(Edit::new("add-text", &options(vec![("elements", Value::from("all"))])).err().unwrap().message, "The list of elements is not valid.");
        assert_eq!(Edit::new("add-text", &options(vec![("elements", Value::List(vec![Value::Int(3)]))])).err().unwrap().message, "The list of elements is not valid.");
        assert!(Edit::new("add-text", &[]).is_ok(), "no elements is found out later, with the file");
        // Taking something out of a page is a tool of the editor alone.
        let erase = || element(vec![("type", Value::from("erase")), ("page", Value::Int(1))]);
        assert!(Edit::new("edit-pdf", &options(vec![("elements", Value::List(vec![erase()]))])).is_ok());
        let refused = Edit::new("add-shapes", &options(vec![("elements", Value::List(vec![erase()]))])).err().unwrap();
        assert_eq!(refused.message, "“erase” elements are not supported by this tool.");
        let many = Value::List((0..=MAX_ELEMENTS).map(|_| element(vec![("type", Value::from("text"))])).collect());
        assert_eq!(Edit::new("add-text", &options(vec![("elements", many)])).err().unwrap().code, "LIMIT_EXCEEDED");
    }

    #[test]
    fn marks_and_phrases_need_someone_who_reads_the_pages() {
        let mark = element(vec![("type", Value::from("underline")), ("page", Value::Int(1))]);
        assert!(Edit::new("highlight-text", &options(vec![("elements", Value::List(vec![mark]))])).unwrap().needs_reader());
        let phrases = Value::List(vec![Value::from("committee"), Value::from("x"), element(vec![("text", Value::from("  revenue ")), ("type", Value::from("strikeout"))])]);
        let edit = Edit::new("highlight-text", &options(vec![("searches", phrases.clone())])).unwrap();
        assert!(edit.needs_reader());
        assert_eq!(edit.searches.iter().map(|search| (search.phrase.as_str(), search.mark)).collect::<Vec<_>>(), vec![("committee", Mark::Highlight), ("revenue", Mark::StrikeOut)]);
        // Only the tool that marks phrases looks at them.
        assert!(!Edit::new("add-annotations", &options(vec![("searches", phrases)])).unwrap().needs_reader());
        let shape = element(vec![("type", Value::from("rect")), ("page", Value::Int(1))]);
        assert!(!Edit::new("add-shapes", &options(vec![("elements", Value::List(vec![shape]))])).unwrap().needs_reader());
        // What is erased has to be found on the page, and that takes reading it.
        let erase = element(vec![("type", Value::from("erase")), ("page", Value::Int(1))]);
        assert!(Edit::new("edit-pdf", &options(vec![("elements", Value::List(vec![erase.clone()]))])).unwrap().needs_reader());
        assert!(crate::needs_pages("edit-pdf", &options(vec![("elements", Value::List(vec![erase]))])));
    }

    #[test]
    fn dates_are_taken_as_pdf_writes_them_or_not_at_all() {
        assert_eq!(pdf_date("D:20261203142500+01'00'").as_deref(), Some("D:20261203142500+01'00'"));
        assert_eq!(pdf_date("D:20261203142500Z").as_deref(), Some("D:20261203142500Z"));
        assert_eq!(pdf_date("D:20261203142500").as_deref(), Some("D:20261203142500"));
        assert_eq!(pdf_date("2026-12-03"), None);
        assert_eq!(pdf_date("D:2026120314250"), None);
        assert_eq!(pdf_date("D:20261203142500+0100"), None);
        assert_eq!(pdf_date("D:20261203142500) /X (y"), None);
    }

    #[test]
    fn a_picture_no_element_shows_is_not_kept() {
        let shown = element(vec![("type", Value::from("image")), ("page", Value::Int(1)), ("asset", Value::from("a"))]);
        let mut edit = Edit::new("add-images", &options(vec![("elements", Value::List(vec![shown]))])).unwrap();
        edit.asset("b", "other.png", Picture::Frames(Vec::new())).unwrap();
        assert!(edit.pictures.is_empty());
        // A picture that could not be read arrives without frames, and the tool says so in its own words.
        let refused = edit.asset("a", "broken.png", Picture::Frames(Vec::new())).err().unwrap();
        assert_eq!((refused.code, refused.message.as_str()), ("UNSUPPORTED_FILE", "“broken.png” is not a readable image."));
        assert_eq!(edit.asset("a", "not.jpg", Picture::Jpeg(vec![1, 2, 3])).err().unwrap().code, "UNSUPPORTED_FILE");
    }
}
