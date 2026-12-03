//! Taking content out of a page for good.
//!
//! A black box that is drawn over a name hides the name from the eye and from nobody else: the
//! letters are still in the file, and anyone can select them, search for them or delete the
//! box. To redact is to take them out. What lies under a mark is removed from what the page
//! draws:
//!
//! - a letter, when the mark covers its middle or a quarter of it. The letters around it stay
//!   where they are: the gap the letter leaves is written as a gap;
//! - the pixels of a picture. A picture the mark covers wholly is not drawn any more; of one it
//!   covers in part, the page gets a copy of its own with the covered pixels painted over;
//! - a drawing the mark covers, and with `strict` every drawing it touches;
//! - the remarks, links and form fields that lie in it, with what they say.
//!
//! Then the mark is filled with its colour.
//!
//! None of this is taken on trust. Every page that was changed is read again from the file as
//! it will be written - by the renderer, which shares no code with what took the letters out -
//! and has to pass four checks: no letter is left under a mark; every letter that was not under
//! one is still there, where it was; what was searched for is not found any more; and, drawn
//! small, the page looks as before everywhere but in the marks. A page that fails one of them,
//! or that holds something this reader of instructions cannot take apart, is replaced by a
//! picture of itself with the marks painted into the pixels. That loses the text of the page,
//! and never a secret.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use hayro::hayro_interpret::font::GlyphRun;
use hayro::hayro_interpret::{interpret_page, BlendMode, CacheKey, ClipPath, Context as Interpreter, Device, DrawMode, DrawProps, Image, ImageData, ImageDrawProps, InterpreterCache, LumaData, SoftMask};
use hayro::hayro_syntax::Pdf;
use hayro::kurbo::{Affine, BezPath, Rect as Area};
use hayro::RenderCache;
use paperloom_core::images::jpeg_object;
use paperloom_core::lopdf::content::Operation;
use paperloom_core::lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream, StringFormat};
use paperloom_core::options::{find, opt_bool, parse_color, Options};
use paperloom_core::pages::{copy_pages, crop_box, make_upright, number, short_number, Matrix, Rect, Shared};
use paperloom_core::pdf::{compress_plain_streams, save_pdf};
use paperloom_core::session::{Context, Draft, Tool};
use paperloom_core::tools::one_file_only;
use paperloom_core::{stem, EngineError, InputFile, Outcome, Value};
use paperloom_edit::elements::{Element, Frame, MAX_ELEMENTS};
use paperloom_edit::paint;

use crate::compress::packed_without_loss;
use crate::content::{self, around, form_frame, inverse, middle, plain, quad_of, touch, Fonts, Letter, Machine, Names, Point, Quad, State, Step, ASCENT, DESCENT, DEEPEST, IDENTITY};
use crate::doc::{self, Round, Seen, Watch};
use crate::draw::{allowed, grey, pixel_size, zoom_for, Canvas, Paper, Pixels};
use crate::encode::jpeg;
use crate::find::Wanted;
use crate::lex::lex;
use crate::text::{self, Char, Line, PageText};

/// A letter goes when a mark covers its middle, or at least this much of it.
const ENOUGH_COVERED: f64 = 0.25;
/// What counts as a letter for that: from a little below its baseline to the height of a
/// capital, in parts of its size. The room above and below, which a line of text has but its
/// letters seldom use, does not count - or a mark on one line would empty the next.
const CORE_BELOW: f64 = 0.15;
const CORE_ABOVE: f64 = 0.75;
/// When a changed page is read again, a letter counts as left under a mark when the mark
/// covers this much of it, or its middle this far from the edge of the mark, in points.
const CLEARLY_COVERED: f64 = 0.4;
const EDGE: f64 = 0.3;
/// A mark that is narrower or lower than this many points is no mark.
pub const SMALLEST_MARK: f64 = 0.5;
/// The quality a picture is packed with again when it was packed with loss before: the one it
/// came with, within these bounds, and this one when that cannot be told.
const PICTURE_QUALITY: u8 = 90;
const PICTURE_QUALITIES: (u8, u8) = (50, 95);
/// A page that cannot be taken apart becomes a picture of this many dots per inch ...
const PAGE_PICTURE_DPI: [f64; 4] = [200.0, 150.0, 100.0, 72.0];
/// ... packed with this quality.
const PAGE_PICTURE_QUALITY: u8 = 88;
/// Pages are checked this many at a time.
const PAGES_IN_A_CHECK: usize = 12;
/// How large pages are drawn to compare them, in pixels a point.
const COMPARE_ZOOM: f64 = 0.6;
/// Two pixels differ when one of their colours differs by more than this (of 255) ...
const CLEARLY_DIFFERENT: u8 = 56;
/// ... or, inside a picture that had to be packed with loss a second time, by more than this:
/// such a picture is never quite the same again, but it must not look like another one.
const DIFFERENT_WHEN_REPACKED: u8 = 128;
/// ... and two pictures of a page differ when more than this share of their pixels do, or
/// more than a handful.
const DIFFERENT_SHARE: f64 = 0.0004;
const DIFFERENT_AT_LEAST: usize = 12;

// --------------------------------------------------------------------------- places

/// A place on a page that is to be emptied, in the page as it is shown: points from the top
/// left corner, x to the right and y down.
#[derive(Clone, Debug)]
pub struct Mark {
    /// Its four corners, going round. They enclose a rectangle, which may stand at any angle.
    pub corners: [Point; 4],
    /// The colour it is filled with afterwards; without one, the place stays empty.
    pub fill: Option<[f64; 3]>,
    /// By how many points the filled area is larger all round than the place that is emptied:
    /// for text that was found, so that the box covers the place generously while the letters
    /// next to it stay.
    pub grown: f64,
}

impl Mark {
    /// An upright box: left, top, right, bottom.
    pub fn of_box(left: f64, top: f64, right: f64, bottom: f64, fill: Option<[f64; 3]>) -> Self {
        Self { corners: [(left, top), (right, top), (right, bottom), (left, bottom)], fill, grown: 0.0 }
    }

    /// A stretch of text as the reader of pages gives it: where it starts, above and below, and
    /// where it ends, above and below.
    pub fn of_stretch(quad: &[(f64, f64); 4], fill: Option<[f64; 3]>, grown: f64) -> Self {
        Self { corners: [quad[0], quad[1], quad[3], quad[2]], fill, grown }
    }

    /// Large enough to be a mark at all.
    pub fn counts(&self) -> bool {
        let side = |from: Point, to: Point| (to.0 - from.0).hypot(to.1 - from.1);
        side(self.corners[0], self.corners[1]) >= SMALLEST_MARK && side(self.corners[1], self.corners[2]) >= SMALLEST_MARK
    }
}

/// A rectangle that may stand at any angle, in whatever coordinates its corners are given.
#[derive(Clone, Debug)]
struct Zone {
    corners: Quad,
    /// One corner, and the directions of the two sides that leave it, each of length 1.
    origin: Point,
    across: Point,
    along: Point,
    width: f64,
    height: f64,
    bounds: Rect,
    fill: Option<[f64; 3]>,
}

impl Zone {
    fn new(corners: Quad, fill: Option<[f64; 3]>) -> Option<Self> {
        let side = |from: Point, to: Point| ((to.0 - from.0), (to.1 - from.1));
        let (first, second) = (side(corners[0], corners[1]), side(corners[0], corners[3]));
        let (width, height) = (first.0.hypot(first.1), second.0.hypot(second.1));
        if !(width > 1e-9 && height > 1e-9 && width.is_finite() && height.is_finite()) {
            return None;
        }
        Some(Self { corners, origin: corners[0], across: (first.0 / width, first.1 / width), along: (second.0 / height, second.1 / height), width, height, bounds: around(&corners), fill })
    }

    /// A point as the zone sees it: along its two sides from its first corner.
    fn local(&self, point: Point) -> Point {
        let (x, y) = (point.0 - self.origin.0, point.1 - self.origin.1);
        (x * self.across.0 + y * self.across.1, x * self.along.0 + y * self.along.1)
    }

    fn own_rect(&self) -> Rect {
        Rect { x0: 0.0, y0: 0.0, x1: self.width, y1: self.height }
    }

    fn holds(&self, point: Point) -> bool {
        let (x, y) = self.local(point);
        x >= -1e-6 && x <= self.width + 1e-6 && y >= -1e-6 && y <= self.height + 1e-6
    }

    /// How much of the area inside four corners lies in the zone: 0 to 1.
    fn share_of(&self, quad: &Quad) -> f64 {
        content::share_inside(&quad.map(|point| self.local(point)), &self.own_rect())
    }

    /// Everything inside four corners lies in the zone.
    fn covers(&self, quad: &Quad) -> bool {
        quad.iter().all(|point| self.holds(*point))
    }

    /// The zone and what four corners enclose have a place in common.
    fn meets(&self, quad: &Quad) -> bool {
        if !touch(&self.bounds, &around(quad)) {
            return false;
        }
        let other = Zone::new(*quad, None);
        self.share_of(quad) > 0.0 || quad.iter().any(|point| self.holds(*point)) || other.is_some_and(|other| self.corners.iter().any(|corner| other.holds(*corner)))
    }

    fn meets_rect(&self, rect: &Rect) -> bool {
        self.meets(&quad_of(rect, &IDENTITY))
    }

    /// The same zone, larger by `by` on every side.
    fn grown(&self, by: f64) -> Zone {
        let corner = |x: f64, y: f64| (self.origin.0 + self.across.0 * x + self.along.0 * y, self.origin.1 + self.across.1 * x + self.along.1 * y);
        let corners = [corner(-by, -by), corner(self.width + by, -by), corner(self.width + by, self.height + by), corner(-by, self.height + by)];
        Zone::new(corners, self.fill).unwrap_or_else(|| self.clone())
    }

    fn moved(&self, to: impl Fn(Point) -> Point) -> Option<Zone> {
        Zone::new(self.corners.map(to), self.fill)
    }
}

/// The part of a letter's box that counts: `corners` are below and above where the letter
/// starts, above and below where it ends, with the whole height of a line between them.
fn core(corners: &Quad) -> Quad {
    let whole = ASCENT + DESCENT;
    let (low, high) = ((DESCENT - CORE_BELOW) / whole, (DESCENT + CORE_ABOVE) / whole);
    let between = |from: Point, to: Point, part: f64| (from.0 + (to.0 - from.0) * part, from.1 + (to.1 - from.1) * part);
    [between(corners[0], corners[1], low), between(corners[0], corners[1], high), between(corners[3], corners[2], high), between(corners[3], corners[2], low)]
}

/// Whether a letter with this core is taken out by one of the zones.
fn goes(core: &Quad, zones: &[Zone]) -> bool {
    let centre = middle(core);
    let bounds = around(core);
    zones.iter().any(|zone| touch(&zone.bounds, &bounds) && (zone.holds(centre) || zone.share_of(core) >= ENOUGH_COVERED))
}

/// The same, for whoever checks afterwards with measures of its own: only a letter that lies
/// clearly under a zone, not one at its very edge.
fn surely_goes(core: &Quad, zones: &[Zone]) -> bool {
    let centre = middle(core);
    let bounds = around(core);
    zones.iter().any(|zone| touch(&zone.bounds, &bounds) && (zone.grown(-EDGE).holds(centre) && zone.width > 2.0 * EDGE && zone.height > 2.0 * EDGE || zone.share_of(core) >= CLEARLY_COVERED))
}

/// The box of a character the reader of pages gave, in the page as it is shown: below and
/// above where it starts, above and below where it ends. `below` and `above` are how far it
/// reaches from its baseline, in parts of its size.
fn char_box(line: &Line, from: text::Point, to: text::Point, size: f64, below: f64, above: f64) -> Quad {
    // Across the baseline, towards the top of the letters; y grows downwards here.
    let up = (line.direction.y, -line.direction.x);
    let at = |point: text::Point, raised: f64| (point.x + up.0 * raised * size, point.y + up.1 * raised * size);
    [at(from, -below), at(from, above), at(to, above), at(to, -below)]
}

fn char_core(line: &Line, character: &Char) -> Quad {
    char_box(line, character.origin, character.end, character.size, CORE_BELOW, CORE_ABOVE)
}

// --------------------------------------------------------------------------- the instructions of a page

/// What becomes of one instruction.
enum Fate {
    Stays,
    Goes,
    Becomes(Vec<u8>),
}

/// Something a rewritten stream draws under a name it did not have before.
enum Made {
    /// A form with what it draws taken out as far as it was marked.
    Form { entries: Dictionary, inner: Box<Rewritten> },
    /// A copy of a picture with pixels painted over: the place of its order in `Work::orders`.
    Picture(usize),
    /// Settings that bring a soft mask - a drawing that says how far what follows shows through -
    /// with that drawing taken apart like a form: the settings, the mask they name, and its form.
    Settings { settings: Dictionary, mask: Dictionary, entries: Dictionary, inner: Box<Rewritten> },
}

impl Made {
    /// The list of names it belongs in.
    fn category(&self) -> &'static [u8] {
        match self {
            Made::Settings { .. } => b"ExtGState",
            _ => b"XObject",
        }
    }
}

/// A stream of instructions after it was gone through.
struct Rewritten {
    /// Its new bytes; nothing when not one byte changed.
    bytes: Option<Vec<u8>>,
    /// What it now draws under new names.
    made: Vec<(Vec<u8>, Made)>,
    /// The names it had, for whoever writes them out with the new ones.
    names: Names,
}

/// A picture of which a copy is wanted with some of its pixels painted over.
struct Order {
    source: ObjectId,
    /// From the square of side 1 a picture is drawn in to the page.
    placed: Matrix,
}

/// Pixels of one bit each, as a PDF packs them: eight to a byte, every row from a new byte.
fn one_bit_rows(width: usize, height: usize, set: impl Fn(usize) -> bool) -> Vec<u8> {
    let row_bytes = width.div_ceil(8);
    let mut packed = vec![0u8; row_bytes * height];
    for row in 0..height {
        for column in 0..width {
            if set(row * width + column) {
                packed[row * row_bytes + column / 8] |= 0x80 >> (column % 8);
            }
        }
    }
    packed
}

fn deflated(bytes: &[u8]) -> Option<Vec<u8>> {
    use std::io::Write;
    let mut encoder = flate2::write::ZlibEncoder::new(Vec::with_capacity(bytes.len() / 8 + 64), flate2::Compression::new(6));
    encoder.write_all(bytes).ok()?;
    encoder.finish().ok()
}

/// Goes through what one page draws.
struct Work<'d> {
    document: &'d Document,
    fonts: &'d mut Fonts,
    /// What takes letters out, and what takes out everything else: both in the coordinates
    /// of the page itself.
    for_text: &'d [Zone],
    for_all: &'d [Zone],
    strict: bool,
    orders: Vec<Order>,
    /// The pictures and forms that were taken out, or replaced by a copy: nothing on the page
    /// may go on naming them unless it still draws them.
    purged: Vec<ObjectId>,
    /// Around everything that was taken out.
    cleared: Vec<Rect>,
    letters: usize,
    /// Something lies under a mark that could not be taken out: the page has to become a picture.
    left_under: Option<&'static str>,
}

fn number_text(value: f64) -> String {
    short_number(value)
}

fn write_string(out: &mut Vec<u8>, bytes: &[u8], format: &StringFormat) {
    match format {
        StringFormat::Hexadecimal => {
            out.push(b'<');
            for byte in bytes {
                out.extend_from_slice(format!("{byte:02X}").as_bytes());
            }
            out.push(b'>');
        }
        StringFormat::Literal => {
            out.push(b'(');
            for &byte in bytes {
                match byte {
                    b'(' | b')' | b'\\' => out.extend_from_slice(&[b'\\', byte]),
                    b'\r' => out.extend_from_slice(b"\\r"),
                    other => out.push(other),
                }
            }
            out.push(b')');
        }
    }
}

/// An instruction that shows text, written again without the letters that go: each leaves a
/// gap as wide as it was, so that every other letter stays where it is.
fn shown_without(operation: &Operation, letters: &[Letter], gone: &[bool]) -> Vec<u8> {
    let operands = &operation.operands;
    let mut out = Vec::new();
    let single;
    let parts: &[Object] = match (operation.operator.as_str(), operands.as_slice()) {
        ("TJ", [Object::Array(parts), ..]) => parts,
        // The same as a move to the next line, and then the text.
        ("'", [string, ..]) => {
            out.extend_from_slice(b"T* ");
            single = [string.clone()];
            &single
        }
        ("\"", [word, letter, string, ..]) => {
            out.extend_from_slice(format!("{} Tw {} Tc T* ", number_text(number(word).unwrap_or(0.0)), number_text(number(letter).unwrap_or(0.0))).as_bytes());
            single = [string.clone()];
            &single
        }
        (_, [string, ..]) => {
            single = [string.clone()];
            &single
        }
        _ => &[],
    };
    out.push(b'[');
    // The move that is due before the next letter, as `TJ` counts: forward is negative.
    let mut due = 0.0;
    let mut next = 0;
    let settle = |out: &mut Vec<u8>, due: &mut f64| {
        if *due != 0.0 {
            out.extend_from_slice(number_text(*due).as_bytes());
            out.push(b' ');
            *due = 0.0;
        }
    };
    for (element, part) in parts.iter().enumerate() {
        match part {
            Object::String(bytes, format) => {
                let mut run: Vec<u8> = Vec::new();
                while next < letters.len() && letters[next].element == element {
                    let letter = &letters[next];
                    if gone[next] {
                        if !run.is_empty() {
                            write_string(&mut out, &run, format);
                            run.clear();
                        }
                        if letter.advance.is_finite() {
                            due -= letter.advance;
                        }
                    } else {
                        if run.is_empty() {
                            settle(&mut out, &mut due);
                        }
                        run.extend_from_slice(bytes.get(letter.start..letter.start + letter.length).unwrap_or(&[]));
                    }
                    next += 1;
                }
                if !run.is_empty() {
                    write_string(&mut out, &run, format);
                }
            }
            other => {
                if let Some(moved) = number(other) {
                    due += moved;
                }
            }
        }
    }
    settle(&mut out, &mut due);
    out.extend_from_slice(b"] TJ");
    out
}

impl Work<'_> {
    /// A name for something new that the names of a stream do not have yet.
    fn free_name(names: &Names, document: &Document, made: &[(Vec<u8>, Made)]) -> Vec<u8> {
        Self::free_name_in(names, document, made, b"XObject")
    }

    fn free_name_in(names: &Names, document: &Document, made: &[(Vec<u8>, Made)], category: &[u8]) -> Vec<u8> {
        let taken = names.taken(document, category);
        (1..)
            .map(|count| format!("Rd{count}").into_bytes())
            .find(|name| !taken.contains(name) && !made.iter().any(|(known, _)| known == name))
            .unwrap_or_default()
    }

    fn clear(&mut self, quad: &Quad) {
        self.cleared.push(around(quad));
    }

    /// Go through a stream of instructions. `top` is the page itself, not a form it draws.
    fn stream(&mut self, bytes: &[u8], names: &Names, start: State, depth: usize, top: bool) -> Rewritten {
        // The document is only read: what is found in it is not held through the work itself.
        let document = self.document;
        let lexed = lex(bytes);
        let mut machine = Machine::new(start);
        let mut fates: Vec<Fate> = (0..lexed.pieces.len()).map(|_| Fate::Stays).collect();
        let mut made: Vec<(Vec<u8>, Made)> = Vec::new();
        // The pieces of the path that is being built, and the marked stretches that are open:
        // where each began, and whether a letter was taken out of it.
        let mut path: Vec<usize> = Vec::new();
        let mut marked: Vec<(usize, bool)> = Vec::new();
        let (mut saved, mut in_text) = (0usize, false);
        let unit = Rect { x0: 0.0, y0: 0.0, x1: 1.0, y1: 1.0 };
        // How many bytes of text in a font that cannot be measured were shown since the place
        // of the text was last set: from then on, nobody knows where on its line the text is.
        let mut unmeasured = 0usize;
        let shown_bytes = |operation: &Operation| -> usize {
            let length = |operand: &Object| match operand {
                Object::String(bytes, _) => bytes.len(),
                Object::Array(parts) => parts.iter().map(|part| if let Object::String(bytes, _) = part { bytes.len() } else { 0 }).sum(),
                _ => 0,
            };
            operation.operands.iter().map(length).sum()
        };

        for (index, piece) in lexed.pieces.iter().enumerate() {
            let operation = &piece.operation;
            match machine.step(document, names, self.fonts, operation) {
                Step::Text(letters) => {
                    if matches!(operation.operator.as_str(), "'" | "\"") {
                        unmeasured = 0;
                    }
                    if unmeasured > 0 {
                        // Measured text behind text that could not be measured: where it starts
                        // is not known. Near a mark, that is not good enough.
                        let reach = machine.reach_of(0, unmeasured);
                        let stretch: Vec<Point> = letters.iter().flat_map(|letter| letter.corners).chain(reach.into_iter().flatten()).collect();
                        if !letters.is_empty() && self.for_text.iter().chain(self.for_all).any(|zone| zone.meets_rect(&around(&stretch))) {
                            self.left_under = Some("text in a font whose letters cannot be measured");
                        }
                        continue;
                    }
                    let gone: Vec<bool> = letters.iter().map(|letter| goes(&core(&letter.corners), self.for_text)).collect();
                    if gone.iter().any(|gone| *gone) {
                        for (letter, _) in letters.iter().zip(&gone).filter(|(_, gone)| **gone) {
                            self.clear(&letter.corners);
                            self.letters += 1;
                        }
                        fates[index] = Fate::Becomes(shown_without(operation, &letters, &gone));
                        marked.iter_mut().for_each(|open| open.1 = true);
                    }
                }
                // Text in a font this reader cannot measure: which of its letters lie under a
                // mark cannot be told, and whoever reads the page again afterwards may not be able
                // to read such text either. So it only stays where it cannot reach a mark,
                // however wide its letters are and whichever way it runs.
                Step::Unsure(_) => {
                    if matches!(operation.operator.as_str(), "'" | "\"") {
                        unmeasured = 0;
                    }
                    let bytes = shown_bytes(operation);
                    let reach = machine.reach_of(bytes, unmeasured);
                    unmeasured += bytes;
                    if reach.iter().any(|quad| self.for_text.iter().chain(self.for_all).any(|zone| zone.meets_rect(&around(quad)))) {
                        self.left_under = Some("text in a font whose letters cannot be measured");
                    }
                }
                Step::Named => {
                    let named = operation.operands.first().and_then(|name| name.as_name().ok()).and_then(|name| names.find(document, b"XObject", name));
                    let Some((id, Object::Stream(stream))) = named else { continue };
                    match stream.dict.get(b"Subtype").and_then(Object::as_name) {
                        Ok(b"Image") => {
                            let placed = machine.state.ctm;
                            let quad = quad_of(&unit, &placed);
                            if self.for_all.iter().any(|zone| zone.covers(&quad)) {
                                fates[index] = Fate::Goes;
                                self.clear(&quad);
                                self.purged.extend(id);
                            } else if self.for_all.iter().any(|zone| zone.meets(&quad)) {
                                match id {
                                    Some(source) => {
                                        self.purged.push(source);
                                        let name = Self::free_name(names, document, &made);
                                        let mut order = b"/".to_vec();
                                        order.extend_from_slice(&name);
                                        order.extend_from_slice(b" Do");
                                        fates[index] = Fate::Becomes(order);
                                        made.push((name, Made::Picture(self.orders.len())));
                                        self.orders.push(Order { source, placed });
                                    }
                                    None => self.left_under = Some("a picture without a number of its own"),
                                }
                            }
                        }
                        Ok(b"Form") => {
                            let (own, frame) = form_frame(document, stream);
                            let onto_page = own.then(&machine.state.ctm);
                            let quad = frame.map(|frame| quad_of(&frame, &onto_page));
                            let meets = |zones: &[Zone]| quad.as_ref().is_none_or(|quad| zones.iter().any(|zone| zone.meets(quad)));
                            if !meets(self.for_all) && !meets(self.for_text) {
                                continue;
                            }
                            if let Some(quad) = quad.as_ref().filter(|quad| self.for_all.iter().any(|zone| zone.covers(quad))) {
                                fates[index] = Fate::Goes;
                                self.clear(quad);
                                self.purged.extend(id);
                                continue;
                            }
                            if depth >= DEEPEST {
                                self.left_under = Some("forms that draw forms without end");
                                continue;
                            }
                            let Some(inner_bytes) = plain(stream) else {
                                self.left_under = Some("a form that cannot be unpacked");
                                continue;
                            };
                            let mut state = machine.state.clone();
                            state.ctm = onto_page;
                            let inner_names = Names::of_form(document, stream).unwrap_or_else(|| names.clone());
                            let inner = self.stream(&inner_bytes, &inner_names, state, depth + 1, false);
                            if inner.bytes.is_some() || !inner.made.is_empty() {
                                self.purged.extend(id);
                                let name = Self::free_name(names, document, &made);
                                let mut order = b"/".to_vec();
                                order.extend_from_slice(&name);
                                order.extend_from_slice(b" Do");
                                fates[index] = Fate::Becomes(order);
                                made.push((name, Made::Form { entries: stream.dict.clone(), inner: Box::new(inner) }));
                            }
                        }
                        _ => {}
                    }
                }
                Step::Inline => {
                    let quad = quad_of(&unit, &machine.state.ctm);
                    if self.for_all.iter().any(|zone| zone.covers(&quad)) {
                        fates[index] = Fate::Goes;
                        self.clear(&quad);
                    } else if self.for_all.iter().any(|zone| zone.meets(&quad)) {
                        self.left_under = Some("a picture that stands in the instructions of the page itself");
                    }
                }
                Step::Path => path.push(index),
                Step::Paint { bounds, paints, clips, tiled } => {
                    let pieces = std::mem::take(&mut path);
                    let Some(bounds) = bounds.filter(|_| paints) else { continue };
                    let quad = quad_of(&bounds, &IDENTITY);
                    let hit = if self.strict { self.for_all.iter().any(|zone| zone.meets(&quad)) } else { self.for_all.iter().any(|zone| zone.covers(&quad)) };
                    if hit {
                        self.clear(&quad);
                        if clips {
                            // The path still says where what follows may be drawn; it is no longer painted.
                            fates[index] = Fate::Becomes(b"n".to_vec());
                        } else {
                            fates[index] = Fate::Goes;
                            for piece in pieces {
                                fates[piece] = Fate::Goes;
                            }
                        }
                    } else if tiled && self.for_all.iter().any(|zone| zone.meets(&quad)) {
                        // A pattern is a drawing of its own, with whatever it holds.
                        self.left_under = Some("an area that is filled with a pattern");
                    }
                }
                Step::Shading => {}
                Step::MarkBegin => marked.push((index, false)),
                Step::MarkEnd => {
                    if let Some((begun, true)) = marked.pop() {
                        if let Some(without) = self.unstated(&lexed.pieces[begun].operation, names) {
                            fates[begun] = Fate::Becomes(without);
                        }
                    }
                }
                Step::Plain => match operation.operator.as_str() {
                    "q" => saved += 1,
                    // A page that restores more than it saved would undo what this tool puts around it.
                    "Q" if saved == 0 && top => fates[index] = Fate::Goes,
                    "Q" => saved = saved.saturating_sub(1),
                    "BT" => {
                        in_text = true;
                        unmeasured = 0;
                    }
                    "ET" => in_text = false,
                    // The place of the text is set anew: it is known again.
                    "Td" | "TD" | "T*" | "Tm" => unmeasured = 0,
                    // Settings that bring a soft mask: a drawing of its own that says how far
                    // what follows shows through. It is drawn where the settings are made, and
                    // what it draws under a mark is taken out of a copy of it like out of a form.
                    "gs" => {
                        let settings = operation.operands.first().and_then(|name| name.as_name().ok()).and_then(|name| names.find(document, b"ExtGState", name)).and_then(|(_, settings)| settings.as_dict().ok());
                        let mask = settings.and_then(|settings| settings.get(b"SMask").ok()).and_then(|mask| document.dereference(mask).ok()).and_then(|(_, mask)| mask.as_dict().ok());
                        let group = mask.and_then(|mask| mask.get(b"G").ok()).and_then(|group| document.dereference(group).ok());
                        let (Some(settings), Some(mask), Some((group_id, Object::Stream(group)))) = (settings, mask, group) else { continue };
                        let (own, frame) = form_frame(document, group);
                        let onto_page = own.then(&machine.state.ctm);
                        let quad = frame.map(|frame| quad_of(&frame, &onto_page));
                        let meets = |zones: &[Zone]| quad.as_ref().is_none_or(|quad| zones.iter().any(|zone| zone.meets(quad)));
                        if !meets(self.for_all) && !meets(self.for_text) {
                            continue;
                        }
                        let inner_bytes = if depth < DEEPEST { plain(group) } else { None };
                        let Some(inner_bytes) = inner_bytes else {
                            self.left_under = Some("a drawing that says how far another shows through");
                            continue;
                        };
                        let mut state = machine.state.clone();
                        state.ctm = onto_page;
                        let inner_names = Names::of_form(document, group).unwrap_or_else(|| names.clone());
                        let inner = self.stream(&inner_bytes, &inner_names, state, depth + 1, false);
                        if inner.bytes.is_some() {
                            self.purged.extend(group_id);
                            let name = Self::free_name_in(names, document, &made, b"ExtGState");
                            let mut order = b"/".to_vec();
                            order.extend_from_slice(&name);
                            order.extend_from_slice(b" gs");
                            fates[index] = Fate::Becomes(order);
                            made.push((name, Made::Settings { settings: settings.clone(), mask: mask.clone(), entries: group.dict.clone(), inner: Box::new(inner) }));
                        }
                    }
                    _ => {}
                },
            }
        }
        // A marked stretch that never ends is treated as one that ended.
        for (begun, touched) in marked {
            if touched {
                if let Some(without) = self.unstated(&lexed.pieces[begun].operation, names) {
                    fates[begun] = Fate::Becomes(without);
                }
            }
        }

        let unchanged = fates.iter().all(|fate| matches!(fate, Fate::Stays));
        if unchanged && !(top && (saved > 0 || in_text)) {
            return Rewritten { bytes: None, made, names: names.clone() };
        }
        // Everything that stays is copied as it stands, byte for byte.
        let mut out = Vec::with_capacity(bytes.len() + 64);
        let mut copied = 0;
        for (piece, fate) in lexed.pieces.iter().zip(&fates) {
            match fate {
                Fate::Stays => continue,
                Fate::Goes => {
                    out.extend_from_slice(&bytes[copied..piece.start]);
                    out.push(b' ');
                }
                Fate::Becomes(new) => {
                    out.extend_from_slice(&bytes[copied..piece.start]);
                    out.extend_from_slice(new);
                }
            }
            copied = piece.end;
        }
        out.extend_from_slice(&bytes[copied..]);
        if top {
            // What the page left open is closed, so that what is drawn after it starts afresh.
            if in_text {
                out.extend_from_slice(b"\nET");
            }
            for _ in 0..saved {
                out.extend_from_slice(b"\nQ");
            }
        }
        Rewritten { bytes: Some(out), made, names: names.clone() }
    }

    /// The instruction that opens a marked stretch, without the text the file states for the
    /// stretch: letters were taken out of it, and what it said they were must not stay behind.
    fn unstated(&self, operation: &Operation, names: &Names) -> Option<Vec<u8>> {
        const SAYS: [&[u8]; 3] = [b"ActualText", b"Alt", b"E"];
        if operation.operator != "BDC" {
            return None;
        }
        let (tag, properties) = (operation.operands.first()?, operation.operands.get(1)?);
        match properties {
            Object::Dictionary(entries) if SAYS.iter().any(|key| entries.has(key)) => {
                let mut kept = entries.clone();
                for key in SAYS {
                    kept.remove(key);
                }
                content::written(vec![Operation::new("BDC", vec![tag.clone(), Object::Dictionary(kept)])])
            }
            Object::Name(name) => {
                let (_, Object::Dictionary(entries)) = names.find(self.document, b"Properties", name)? else { return None };
                // The properties belong to the file, and others may use them: the stretch is
                // marked without them.
                SAYS.iter().any(|key| entries.has(key)).then(|| content::written(vec![Operation::new("BMC", vec![tag.clone()])])).flatten()
            }
            _ => None,
        }
    }
}

// --------------------------------------------------------------------------- pictures

/// A picture as it goes into the document: the picture itself, and the one that says where it
/// shows through.
struct Painted {
    picture: Stream,
    mask: Option<Stream>,
}

/// Whether a picture is packed in a way that loses some of it - as photographs are.
fn packed_with_loss(picture: &Stream) -> bool {
    picture.filters().unwrap_or_default().iter().any(|step| matches!(*step, b"DCTDecode" | b"DCT" | b"JPXDecode"))
}

/// The quality for packing a picture again that was packed with loss. A photograph that is
/// written at a higher quality than it came with only grows; at a lower one it loses.
fn quality_again(picture: &Stream) -> u8 {
    let filters = picture.filters().unwrap_or_default();
    let alone = filters.len() == 1 && matches!(filters[0], b"DCTDecode" | b"DCT");
    match alone.then(|| crate::compress::jpeg_quality(&picture.content)).flatten() {
        Some(quality) => (quality.round() as u8).clamp(PICTURE_QUALITIES.0, PICTURE_QUALITIES.1),
        None => PICTURE_QUALITY,
    }
}

/// Whether a point lies inside four corners that go round, give or take `slack`.
fn inside_corners(corners: &Quad, point: Point, slack: f64) -> bool {
    let mut turn = 0.0;
    for index in 0..4 {
        let (from, to) = (corners[index], corners[(index + 1) % 4]);
        turn += (to.0 - from.0) * (to.1 + from.1);
    }
    // Which way round the corners go decides on which side of every edge the inside is.
    let way = if turn > 0.0 { -1.0 } else { 1.0 };
    (0..4).all(|index| {
        let (from, to) = (corners[index], corners[(index + 1) % 4]);
        let (along_x, along_y) = (to.0 - from.0, to.1 - from.1);
        let length = along_x.hypot(along_y);
        length <= 0.0 || (along_x * (point.1 - from.1) - along_y * (point.0 - from.0)) * way / length >= -slack
    })
}

/// Paint over the pixels four corners enclose. `set` is given the place of each pixel in the
/// data: its row and its column.
fn paint_over(width: usize, height: usize, corners: &Quad, slack: f64, mut set: impl FnMut(usize, usize)) {
    let bounds = around(corners);
    let first_column = (bounds.x0 - slack).floor().max(0.0) as usize;
    let last_column = ((bounds.x1 + slack).ceil().max(0.0) as usize).min(width);
    let first_row = (bounds.y0 - slack).floor().max(0.0) as usize;
    let last_row = ((bounds.y1 + slack).ceil().max(0.0) as usize).min(height);
    for row in first_row..last_row {
        for column in first_column..last_column {
            if inside_corners(corners, (column as f64 + 0.5, row as f64 + 0.5), slack) {
                set(row, column);
            }
        }
    }
}

fn colour_bytes(colour: Option<[f64; 3]>) -> [u8; 3] {
    // What is emptied without a colour is left white, like paper.
    colour.unwrap_or([1.0, 1.0, 1.0]).map(|channel| (channel.clamp(0.0, 1.0) * 255.0).round() as u8)
}

/// Makes the copies of pictures that were ordered while the renderer goes through the page: it
/// knows how to unpack every kind of picture a PDF can hold.
struct Painter<'p> {
    document: &'p Document,
    orders: &'p [Order],
    zones: &'p [Zone],
    painted: Vec<Option<Painted>>,
    seen: HashSet<ObjectId>,
    failed: bool,
    /// The soft masks of the page that were looked into already.
    looked_into: HashSet<u128>,
}

impl Painter<'_> {
    fn paint(&self, order: &Order, source: &Stream, picture: &ImageData, alpha: Option<&LumaData>) -> Option<Painted> {
        let (width, height, channels, data) = match picture {
            ImageData::Rgb(rgb) => (rgb.width as usize, rgb.height as usize, 3usize, &rgb.data),
            ImageData::Luma(luma) => (luma.width as usize, luma.height as usize, 1usize, &luma.data),
        };
        if width == 0 || height == 0 || data.len() != width * height * channels {
            return None;
        }
        let mut data = data.clone();
        let mut alpha = alpha.filter(|alpha| alpha.width as usize == width && alpha.height as usize == height && alpha.data.len() == width * height).map(|alpha| alpha.data.clone());
        // From the page to the pixels: the picture is drawn in a square of side 1, its first
        // row at the top.
        let onto_square = inverse(&order.placed)?;
        let to_pixels = |point: Point| {
            let (x, y) = onto_square.apply(point.0, point.1);
            (x * width as f64, (1.0 - y) * height as f64)
        };
        for zone in self.zones {
            let corners = zone.corners.map(to_pixels);
            let colour = colour_bytes(zone.fill);
            let shade = grey(colour[0], colour[1], colour[2]);
            // A pixel the edge of the mark only grazes goes as well.
            paint_over(width, height, &corners, 0.75, |row, column| {
                let at = (row * width + column) * channels;
                if channels == 3 {
                    data[at..at + 3].copy_from_slice(&colour);
                } else {
                    data[at] = shade;
                }
                // What is painted over shows; nothing of its shape is left in what says where
                // the picture shows through.
                if let Some(alpha) = &mut alpha {
                    alpha[row * width + column] = 255;
                }
            });
        }

        let lossy = packed_with_loss(source);
        let cleaned = |old: &Dictionary| {
            let mut entries = old.clone();
            for key in [&b"Filter"[..], b"DecodeParms", b"Decode", b"Intent", b"Metadata", b"Length", b"Mask", b"SMask", b"SMaskInData", b"ImageMask", b"Matte", b"OC", b"Alternates", b"Name", b"ColorSpace"] {
                entries.remove(key);
            }
            entries.set("Type", "XObject");
            entries.set("Subtype", "Image");
            entries.set("Width", width as i64);
            entries.set("Height", height as i64);
            entries
        };
        let entries = |old: &Dictionary, grey: bool, as_jpeg: bool| {
            let mut entries = cleaned(old);
            entries.set("BitsPerComponent", 8);
            entries.set("ColorSpace", if grey { "DeviceGray" } else { "DeviceRGB" });
            if as_jpeg {
                entries.set("Filter", "DCTDecode");
            } else {
                entries.set("Filter", "FlateDecode");
                entries.set("DecodeParms", dictionary! { "Predictor" => 15, "Colors" => if grey { 1 } else { 3 }, "BitsPerComponent" => 8, "Columns" => width as i64 });
            }
            entries
        };
        let mask = match alpha {
            Some(alpha) if alpha.iter().any(|value| *value != 255) => {
                let shades = Pixels { width: width as u32, height: height as u32, channels: 1, data: alpha, opaque: true };
                Some(Stream::new(entries(&Dictionary::new(), true, false), packed_without_loss(&shades).ok()?).with_compression(false))
            }
            _ => None,
        };
        // A picture of black and white - a scan as a scanner stores text - stays one: a bit a pixel.
        let one_bit = channels == 1 && !lossy && source.dict.get(b"BitsPerComponent").ok().and_then(|bits| bits.as_i64().ok()) == Some(1) && data.iter().all(|value| *value == 0 || *value == 255);
        if one_bit {
            let mut entries = cleaned(&source.dict);
            entries.set("BitsPerComponent", 1);
            entries.set("ColorSpace", "DeviceGray");
            entries.set("Filter", "FlateDecode");
            let packed = deflated(&one_bit_rows(width, height, |pixel| data[pixel] != 0))?;
            return Some(Painted { picture: Stream::new(entries, packed).with_compression(false), mask });
        }
        let pixels = Pixels { width: width as u32, height: height as u32, channels: channels as u8, data, opaque: true };
        let packed = if lossy { jpeg(&pixels, quality_again(source), None).ok()? } else { packed_without_loss(&pixels).ok()? };
        drop(pixels);
        Some(Painted { picture: Stream::new(entries(&source.dict, channels == 1, lossy), packed).with_compression(false), mask })
    }

    /// The same for a stencil - a shape that is filled with a colour, with a bit for every
    /// pixel that says whether the colour goes there: under a mark it goes nowhere. `shape`
    /// holds 255 where the colour goes.
    fn cut(&self, order: &Order, source: &Stream, shape: &LumaData) -> Option<Painted> {
        let (width, height) = (shape.width as usize, shape.height as usize);
        if width == 0 || height == 0 || shape.data.len() != width * height {
            return None;
        }
        let mut data = shape.data.clone();
        let onto_square = inverse(&order.placed)?;
        let to_pixels = |point: Point| {
            let (x, y) = onto_square.apply(point.0, point.1);
            (x * width as f64, (1.0 - y) * height as f64)
        };
        for zone in self.zones {
            paint_over(width, height, &zone.corners.map(to_pixels), 0.75, |row, column| data[row * width + column] = 0);
        }
        let mut entries = source.dict.clone();
        for key in [&b"Filter"[..], b"DecodeParms", b"Decode", b"Metadata", b"Length", b"OC", b"Alternates", b"Name", b"ColorSpace"] {
            entries.remove(key);
        }
        entries.set("Width", width as i64);
        entries.set("Height", height as i64);
        entries.set("ImageMask", true);
        entries.set("BitsPerComponent", 1);
        entries.set("Filter", "FlateDecode");
        // As a PDF counts the bits of a stencil: the colour goes where the bit is 0.
        let packed = deflated(&one_bit_rows(width, height, |pixel| data[pixel] < 128))?;
        Some(Painted { picture: Stream::new(entries, packed).with_compression(false), mask: None })
    }
}

impl<'a> Painter<'_> {
    /// A soft mask is a drawing of its own, which whoever draws has to ask for - and it may
    /// hold pictures that were ordered.
    fn look_into(&mut self, mask: Option<&SoftMask<'a>>) {
        if let Some(mask) = mask {
            if self.looked_into.insert(mask.cache_key()) {
                mask.interpret(self);
            }
        }
    }
}

impl<'a> Device<'a> for Painter<'_> {
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn pop_clip(&mut self) {}
    fn pop_transparency_group(&mut self) {}

    fn draw_path(&mut self, _: &BezPath, props: DrawProps<'a>, _: &DrawMode) {
        self.look_into(props.soft_mask.as_ref());
    }

    fn draw_glyph_run(&mut self, _: &GlyphRun<'_, 'a>, props: DrawProps<'a>, _: &DrawMode) {
        self.look_into(props.soft_mask.as_ref());
    }

    fn push_transparency_group(&mut self, _: f32, mask: Option<SoftMask<'a>>, _: BlendMode) {
        self.look_into(mask.as_ref());
    }

    fn draw_image(&mut self, image: Image<'a, '_>, props: ImageDrawProps<'a>) {
        self.look_into(props.soft_mask.as_ref());
        let identity = match &image {
            Image::Raster(raster) => raster.stream().obj_id(),
            Image::Stencil(stencil) => stencil.stream().obj_id(),
        };
        let id: ObjectId = (identity.obj_number, u16::try_from(identity.gen_number).unwrap_or(0));
        if !self.orders.iter().any(|order| order.source == id) || !self.seen.insert(id) {
            return;
        }
        let Ok(Object::Stream(source)) = self.document.get_object(id) else {
            self.failed = true;
            return;
        };
        // The pixels, a copy of them for every order, and what the copy is packed into.
        if !allowed(image.width() as usize * image.height() as usize * 9) {
            self.failed = true;
            return;
        }
        let mut made: Vec<(usize, Option<Painted>)> = Vec::new();
        let mine = |order: &&Order| order.source == id;
        match &image {
            Image::Raster(raster) => {
                let mut unpacked: Option<(ImageData, Option<LumaData>)> = None;
                raster.with_rgba(|picture, alpha| unpacked = Some((picture, alpha)), None);
                let Some((picture, alpha)) = unpacked else {
                    self.failed = true;
                    return;
                };
                for (place, order) in self.orders.iter().enumerate().filter(|(_, order)| mine(order)) {
                    made.push((place, self.paint(order, source, &picture, alpha.as_ref())));
                }
            }
            Image::Stencil(stencil) => {
                let mut unpacked: Option<LumaData> = None;
                stencil.with_stencil(|shape, _| unpacked = Some(shape), None);
                let Some(shape) = unpacked else {
                    self.failed = true;
                    return;
                };
                for (place, order) in self.orders.iter().enumerate().filter(|(_, order)| mine(order)) {
                    made.push((place, self.cut(order, source, &shape)));
                }
            }
        }
        for (place, painted) in made {
            match painted {
                Some(painted) => self.painted[place] = Some(painted),
                None => self.failed = true,
            }
        }
    }
}

// --------------------------------------------------------------------------- the page as a whole

/// What the remarks of a page - notes, links, form fields - are asked: whether one that
/// covers this rectangle goes.
fn drop_remarks(document: &mut Document, page: ObjectId, goes: impl Fn(&Rect) -> bool) -> Vec<Rect> {
    let listed: Vec<Object> = document
        .get_dictionary(page)
        .ok()
        .and_then(|entries| entries.get(b"Annots").ok())
        .and_then(|list| document.dereference(list).ok())
        .and_then(|(_, list)| list.as_array().ok())
        .cloned()
        .unwrap_or_default();
    if listed.is_empty() {
        return Vec::new();
    }
    let place_of = |entries: &Dictionary| -> Option<Rect> {
        let parts: Vec<f64> = entries.get(b"Rect").ok().and_then(|rect| document.dereference(rect).ok()).and_then(|(_, rect)| rect.as_array().ok())?.iter().filter_map(number).collect();
        (parts.len() >= 4).then(|| Rect::new(parts[0], parts[1], parts[2], parts[3]))
    };
    let mut gone: BTreeSet<ObjectId> = BTreeSet::new();
    let mut cleared = Vec::new();
    let mut kept: Vec<Object> = Vec::new();
    for item in &listed {
        let entries = match item {
            Object::Reference(id) => document.get_dictionary(*id).ok(),
            Object::Dictionary(entries) => Some(entries),
            _ => None,
        };
        // A remark without a place is taken to lie everywhere. A mark on text - a highlight, a
        // line under or through it - says which stretches of text it is on; it lies where they
        // lie, not everywhere between the first and the last of them.
        let place = entries.and_then(place_of);
        let stretches: Vec<Rect> = entries
            .filter(|entries| entries.get(b"Subtype").and_then(Object::as_name).is_ok_and(|kind| matches!(kind, b"Highlight" | b"Underline" | b"StrikeOut" | b"Squiggly")))
            .and_then(|entries| entries.get(b"QuadPoints").ok())
            .and_then(|points| document.dereference(points).ok())
            .and_then(|(_, points)| points.as_array().ok())
            .map(|points| {
                let numbers: Vec<f64> = points.iter().filter_map(number).collect();
                numbers.chunks_exact(8).map(|quad| around(&[(quad[0], quad[1]), (quad[2], quad[3]), (quad[4], quad[5]), (quad[6], quad[7])])).collect()
            })
            .unwrap_or_default();
        let hit = if stretches.is_empty() { place.as_ref().is_none_or(&goes) } else { stretches.iter().any(&goes) };
        if hit {
            cleared.extend(place);
            if let Object::Reference(id) = item {
                gone.insert(*id);
            }
        } else {
            kept.push(item.clone());
        }
    }
    if kept.len() == listed.len() {
        return Vec::new();
    }
    // What belongs to a remark that goes, goes with it: the window it opens, the answers to it.
    let follows = |entries: &Dictionary, gone: &BTreeSet<ObjectId>| [&b"Parent"[..], b"IRT"].iter().any(|key| matches!(entries.get(key), Ok(Object::Reference(id)) if gone.contains(id)));
    loop {
        let before = gone.len();
        kept.retain(|item| match item {
            Object::Reference(id) => match document.get_dictionary(*id) {
                Ok(entries) if entries.get(b"Subtype").and_then(Object::as_name).is_ok_and(|kind| kind != b"Widget") && follows(entries, &gone) => {
                    gone.insert(*id);
                    false
                }
                _ => true,
            },
            _ => true,
        });
        if gone.len() == before {
            break;
        }
    }

    // A field of a form that goes takes what was filled in with it: its value lives in the
    // field, which may stand apart from the place on the page.
    let mut fields: BTreeSet<ObjectId> = BTreeSet::new();
    for &id in &gone {
        let mut current = id;
        if !document.get_dictionary(id).is_ok_and(|entries| entries.get(b"Subtype").and_then(Object::as_name).is_ok_and(|kind| kind == b"Widget")) {
            continue;
        }
        for _ in 0..32 {
            fields.insert(current);
            match document.get_dictionary(current).ok().and_then(|entries| entries.get(b"Parent").ok()).and_then(|parent| parent.as_reference().ok()) {
                // Only as far up as the field itself: where the kind of the field is said.
                Some(parent) if !document.get_dictionary(current).is_ok_and(|entries| entries.has(b"FT")) => current = parent,
                _ => break,
            }
        }
    }
    for &field in &fields {
        if let Ok(entries) = document.get_dictionary_mut(field) {
            for key in [&b"V"[..], b"DV", b"RV", b"AP", b"MK"] {
                entries.remove(key);
            }
        }
    }
    let other_places: Vec<ObjectId> = fields
        .iter()
        .flat_map(|field| document.get_dictionary(*field).ok().and_then(|entries| entries.get(b"Kids").ok()).and_then(|kids| kids.as_array().ok()).cloned().unwrap_or_default())
        .filter_map(|kid| kid.as_reference().ok())
        .filter(|kid| !gone.contains(kid))
        .collect();
    for kid in other_places {
        // The same field shown elsewhere must not go on showing what was filled in.
        if let Ok(entries) = document.get_dictionary_mut(kid) {
            entries.remove(b"AP");
        }
    }
    for &id in &gone {
        // The remark itself: an empty dictionary where something may still point at it.
        document.objects.insert(id, Object::Dictionary(Dictionary::new()));
    }
    // The form no longer lists what is gone.
    let unlisted = |list: &[Object]| -> Vec<Object> { list.iter().filter(|item| !matches!(item, Object::Reference(id) if gone.contains(id))).cloned().collect() };
    let holders: Vec<ObjectId> = document.objects.iter().filter(|(_, object)| object.as_dict().is_ok_and(|entries| entries.has(b"Kids") || entries.has(b"Fields"))).map(|(id, _)| *id).collect();
    for holder in holders {
        let Ok(entries) = document.get_dictionary_mut(holder) else { continue };
        for key in [&b"Kids"[..], b"Fields"] {
            if let Ok(Object::Array(list)) = entries.get(key) {
                let fewer = unlisted(list);
                if fewer.len() != list.len() {
                    entries.set(key, Object::Array(fewer));
                }
            }
        }
    }
    if let Some(form) = document.catalog_mut().ok().and_then(|catalog| catalog.get_mut(b"AcroForm").ok()).and_then(|form| form.as_dict_mut().ok()) {
        if let Ok(Object::Array(list)) = form.get(b"Fields") {
            let fewer = unlisted(list);
            form.set("Fields", Object::Array(fewer));
        }
    }
    if let Ok(entries) = document.get_dictionary_mut(page) {
        if kept.is_empty() {
            entries.remove(b"Annots");
        } else {
            entries.set("Annots", Object::Array(kept));
        }
    }
    cleared
}

/// A mark as it is laid on a page: where letters go, and where it is filled.
#[derive(Clone)]
struct Laid {
    /// In the page as it is shown.
    shown: Zone,
    shown_grown: Zone,
}

/// A page that was changed and waits to be checked.
struct Waiting {
    index: usize,
    page: ObjectId,
    /// What takes letters out, in the page as it is shown: the marks, and around every glyph
    /// one of them reaches far enough into.
    for_text: Vec<Zone>,
    /// What is filled.
    filled: Vec<Zone>,
    /// Around what was taken out, in the page as it is shown.
    cleared: Vec<Rect>,
    /// Around the pictures that were packed with loss a second time.
    repacked: Vec<Rect>,
    before: PageText,
    strict: bool,
}

/// Takes content out of the pages of one file, and checks every page it changed.
pub struct Redactor {
    fonts: Fonts,
    canvas: Canvas,
    watch: Watch,
    waiting: Vec<Waiting>,
    /// The pages that became pictures, counted from 1, and why each did.
    pub pictured: Vec<usize>,
    pub reasons: Vec<String>,
    /// Letters were taken out somewhere: what the file says about the order and the meaning of
    /// its text no longer fits.
    pub text_changed: bool,
    /// The pictures and forms that were taken out of a page, or replaced by a copy.
    purged: BTreeSet<ObjectId>,
    /// The copies of pictures that were made, with pixels painted over.
    fresh: HashSet<ObjectId>,
}

impl Default for Redactor {
    fn default() -> Self {
        Self::new()
    }
}

/// From the page as it is shown to the page's own coordinates, for a page that is upright.
fn onto_page(document: &Document, page: ObjectId) -> impl Fn(Point) -> Point {
    let crop = crop_box(document, page);
    move |point: Point| (crop.x0 + point.0, crop.y1 - point.1)
}

impl Redactor {
    pub fn new() -> Self {
        Self { fonts: Fonts::default(), canvas: Canvas::new(), watch: Watch::new(), waiting: Vec::new(), pictured: Vec::new(), reasons: Vec::new(), text_changed: false, purged: BTreeSet::new(), fresh: HashSet::new() }
    }

    /// The text of a page as the file has it.
    pub fn read(&self, seen: &Seen, index: usize) -> Outcome<PageText> {
        let cache = InterpreterCache::new();
        Ok(text::read(seen.page(index)?, &cache, &self.watch.settings))
    }

    /// Take out of a page what lies under `marks`. The page - number `index` of the file, counted
    /// from 0 - has been turned upright; `before` is its text as the file has it. The page is
    /// checked later (`check`), together with others.
    #[allow(clippy::too_many_arguments)]
    pub fn take_out(&mut self, cx: &mut Context, seen: &Seen, document: &mut Document, index: usize, page: ObjectId, marks: &[Mark], before: PageText, strict: bool) -> Outcome<()> {
        let laid: Vec<Laid> = marks
            .iter()
            .filter_map(|mark| {
                let shown = Zone::new(mark.corners, mark.fill)?;
                Some(Laid { shown_grown: shown.grown(mark.grown), shown })
            })
            .collect();
        if laid.is_empty() {
            return Ok(());
        }
        // A glyph that stands for several letters goes as a whole when a mark takes one of
        // them: around every such glyph there is a zone of its own.
        let mut for_text: Vec<Zone> = laid.iter().map(|laid| laid.shown.clone()).collect();
        let marks_only = for_text.clone();
        for line in before.blocks.iter().flat_map(|block| &block.lines) {
            for character in line.chars.iter().filter(|character| !character.made_up && character.glyph.is_some()) {
                if goes(&char_core(line, character), &marks_only) {
                    let (from, to) = character.whole();
                    for_text.extend(Zone::new(char_box(line, from, to, character.size, DESCENT, ASCENT), None));
                }
            }
        }
        let filled: Vec<Zone> = laid.iter().map(|laid| laid.shown_grown.clone()).collect();

        let to_page = onto_page(document, page);
        let own_text: Vec<Zone> = for_text.iter().filter_map(|zone| zone.moved(&to_page)).collect();
        let own_filled: Vec<Zone> = filled.iter().filter_map(|zone| zone.moved(&to_page)).collect();

        let names = Names::of_page(document, page);
        let Some(bytes) = content::page_bytes(document, page) else {
            return self.picture_instead(cx, seen, document, index, page, &filled, "what it draws cannot be unpacked");
        };
        let (rewritten, orders, mut cleared, letters, left_under) = {
            let mut work =
                Work { document: &*document, fonts: &mut self.fonts, for_text: &own_text, for_all: &own_filled, strict, orders: Vec::new(), purged: Vec::new(), cleared: Vec::new(), letters: 0, left_under: None };
            let rewritten = work.stream(&bytes, &names, State::new(IDENTITY), 0, true);
            self.purged.extend(work.purged);
            (rewritten, work.orders, work.cleared, work.letters, work.left_under)
        };
        if let Some(reason) = left_under {
            return self.picture_instead(cx, seen, document, index, page, &filled, reason);
        }

        // The copies of pictures that were ordered, made by the renderer from the file as it came.
        let mut painted: Vec<Option<Painted>> = (0..orders.len()).map(|_| None).collect();
        let unit = Rect { x0: 0.0, y0: 0.0, x1: 1.0, y1: 1.0 };
        let repacked: Vec<Rect> = orders
            .iter()
            .filter(|order| matches!(document.get_object(order.source), Ok(Object::Stream(source)) if packed_with_loss(source)))
            .map(|order| around(&quad_of(&unit, &order.placed)))
            .collect();
        if !orders.is_empty() {
            let source = seen.page(index)?;
            let cache = InterpreterCache::new();
            let mut painter = Painter { document: &*document, orders: &orders, zones: &own_filled, painted, seen: HashSet::new(), failed: false, looked_into: HashSet::new() };
            let mut interpreter = Interpreter::new(Affine::IDENTITY, Area::new(0.0, 0.0, 1.0, 1.0), &cache, seen.pdf.xref(), self.watch.settings.clone());
            interpret_page(source, &mut interpreter, &mut painter);
            let failed = painter.failed;
            painted = painter.painted;
            if failed || painted.iter().any(Option::is_none) {
                return self.picture_instead(cx, seen, document, index, page, &filled, "a picture under a mark cannot be unpacked here");
            }
        }

        // Now the document is changed: the new forms and pictures, the page, its remarks.
        let resources = settle(document, &rewritten, &bytes, &mut painted, &self.purged, &mut self.fresh);
        let mut drawing: Vec<u8> = Vec::with_capacity(bytes.len() + 256);
        drawing.extend_from_slice(b"q\n");
        drawing.extend_from_slice(rewritten.bytes.as_deref().unwrap_or(&bytes));
        drawing.extend_from_slice(b"\nQ\n");
        drawing.extend_from_slice(&boxes(&own_filled));
        let stream = document.add_object(paint::stream(Dictionary::new(), drawing));
        let touches = |rect: &Rect| own_filled.iter().any(|zone| zone.meets_rect(rect));
        let remarks = drop_remarks(document, page, touches);
        cleared.extend(remarks);
        if let Ok(entries) = document.get_dictionary_mut(page) {
            entries.set("Contents", Object::Reference(stream));
            if let Some(resources) = resources {
                entries.set("Resources", Object::Dictionary(resources));
            }
            // A small picture of the page as it was, and what other programs noted about it.
            for key in [&b"Thumb"[..], b"PieceInfo"] {
                entries.remove(key);
            }
        }
        if letters > 0 {
            self.text_changed = true;
        }

        // Back into the page as it is shown, where the check looks.
        let crop = crop_box(document, page);
        let as_shown = |rect: &Rect| Rect::new(rect.x0 - crop.x0, crop.y1 - rect.y0, rect.x1 - crop.x0, crop.y1 - rect.y1);
        let cleared = cleared.iter().map(as_shown).collect();
        let repacked = repacked.iter().map(as_shown).collect();
        self.waiting.push(Waiting { index, page, for_text, filled, cleared, repacked, before, strict });
        Ok(())
    }
}

/// The instructions that fill the marks, each in its colour, on top of everything else: short,
/// because a search may leave hundreds of them on a page. The colour is said when it changes, and
/// a box that stands upright is written as the rectangle it is.
fn boxes(zones: &[Zone]) -> Vec<u8> {
    let mut drawing = String::new();
    let mut current: Option<[f64; 3]> = None;
    for zone in zones {
        let Some(colour) = zone.fill else { continue };
        if current != Some(colour) {
            drawing.push_str(&format!("{} {} {} rg\n", short_number(colour[0]), short_number(colour[1]), short_number(colour[2])));
            current = Some(colour);
        }
        let bounds = &zone.bounds;
        let on_an_edge = |corner: &Point| ((corner.0 - bounds.x0).abs() < 1e-6 || (corner.0 - bounds.x1).abs() < 1e-6) && ((corner.1 - bounds.y0).abs() < 1e-6 || (corner.1 - bounds.y1).abs() < 1e-6);
        if zone.corners.iter().all(on_an_edge) {
            drawing.push_str(&format!("{} {} {} {} re f\n", short_number(bounds.x0), short_number(bounds.y0), short_number(bounds.x1 - bounds.x0), short_number(bounds.y1 - bounds.y0)));
        } else {
            let corners: Vec<String> = zone.corners.iter().map(|corner| format!("{} {}", short_number(corner.0), short_number(corner.1))).collect();
            drawing.push_str(&format!("{} m {} l {} l {} l h f\n", corners[0], corners[1], corners[2], corners[3]));
        }
    }
    if drawing.is_empty() {
        return Vec::new();
    }
    format!("q\n{drawing}Q\n").into_bytes()
}

/// The names a stream of instructions uses: those it draws pictures and forms under, and those
/// of the settings it makes. Nothing when that cannot be told for sure: the instructions cannot
/// be read to their end, or they draw a form that has no names of its own and may use any of
/// those of whoever draws it.
fn names_used(document: &Document, names: &Names, bytes: &[u8]) -> Option<HashSet<(&'static [u8], Vec<u8>)>> {
    let lexed = lex(bytes);
    if !lexed.complete(bytes) {
        return None;
    }
    let mut used = HashSet::new();
    for piece in &lexed.pieces {
        let category: &'static [u8] = match piece.operation.operator.as_str() {
            "Do" => b"XObject",
            "gs" => b"ExtGState",
            _ => continue,
        };
        let name = piece.operation.operands.first().and_then(|name| name.as_name().ok())?;
        if let (b"XObject", Some((_, Object::Stream(named)))) = (category, names.find(document, b"XObject", name)) {
            if named.dict.get(b"Subtype").and_then(Object::as_name).is_ok_and(|kind| kind == b"Form") && !named.dict.has(b"Resources") {
                return None;
            }
        }
        used.insert((category, name.to_vec()));
    }
    Some(used)
}

/// The names of a stream without those that stand for something that was taken out and that the
/// stream does not use. Nothing when there is no such name.
fn without_purged(document: &Document, names: &Names, bytes: &[u8], purged: &BTreeSet<ObjectId>) -> Option<Dictionary> {
    // A picture or a form that was taken out; settings whose soft mask was.
    let stands_for_purged = |category: &[u8], name: &[u8]| match names.find(document, category, name) {
        Some((Some(id), _)) if category == b"XObject" => purged.contains(&id),
        Some((_, Object::Dictionary(settings))) if category == b"ExtGState" => {
            let mask = settings.get(b"SMask").ok().and_then(|mask| document.dereference(mask).ok()).and_then(|(_, mask)| mask.as_dict().ok());
            mask.and_then(|mask| mask.get(b"G").ok()).and_then(|group| group.as_reference().ok()).is_some_and(|group| purged.contains(&group))
        }
        _ => false,
    };
    let mut listed: Vec<(&'static [u8], Vec<u8>)> = Vec::new();
    for category in [&b"XObject"[..], b"ExtGState"] {
        listed.extend(names.taken(document, category).into_iter().filter(|name| stands_for_purged(category, name)).map(|name| (category, name)));
    }
    if listed.is_empty() {
        return None;
    }
    let used = names_used(document, names, bytes)?;
    let unused: Vec<(&'static [u8], Vec<u8>)> = listed.into_iter().filter(|entry| !used.contains(entry)).collect();
    if unused.is_empty() {
        return None;
    }
    let mut fewer = Names::new(names.with_more(document, b"XObject", &[]));
    for category in [&b"XObject"[..], b"ExtGState"] {
        let gone: Vec<Vec<u8>> = unused.iter().filter(|(list, _)| *list == category).map(|(_, name)| name.clone()).collect();
        if !gone.is_empty() {
            fewer = Names::new(fewer.with_fewer(document, category, &gone));
        }
    }
    Some(fewer.with_more(document, b"XObject", &[]))
}

/// Put what a rewritten stream newly draws into the document. The answer is the names of the
/// stream as they are now - with the new ones, without those of what was taken out - when
/// they changed. `fresh` gets the pictures that were made.
fn settle(document: &mut Document, rewritten: &Rewritten, original: &[u8], painted: &mut [Option<Painted>], purged: &BTreeSet<ObjectId>, fresh: &mut HashSet<ObjectId>) -> Option<Dictionary> {
    let mut added: Vec<(&'static [u8], Vec<u8>, ObjectId)> = Vec::with_capacity(rewritten.made.len());
    for (name, made) in &rewritten.made {
        let id = match made {
            Made::Picture(place) => {
                let Some(Painted { mut picture, mask }) = painted.get_mut(*place).and_then(Option::take) else { continue };
                if let Some(mask) = mask {
                    let mask = document.add_object(mask);
                    picture.dict.set("SMask", Object::Reference(mask));
                }
                let id = document.add_object(picture);
                fresh.insert(id);
                id
            }
            Made::Form { entries, inner } => {
                let Some(form) = settle_form(document, entries, inner, painted, purged, fresh) else { continue };
                form
            }
            Made::Settings { settings, mask, entries, inner } => {
                let Some(form) = settle_form(document, entries, inner, painted, purged, fresh) else { continue };
                let mut mask = mask.clone();
                mask.set("G", Object::Reference(form));
                let mut settings = settings.clone();
                settings.set("SMask", Object::Dictionary(mask));
                document.add_object(Object::Dictionary(settings))
            }
        };
        added.push((made.category(), name.clone(), id));
    }
    let bytes = rewritten.bytes.as_deref().unwrap_or(original);
    let mut names: Option<Names> = None;
    for category in [&b"XObject"[..], b"ExtGState"] {
        let more: Vec<(Vec<u8>, ObjectId)> = added.iter().filter(|(list, _, _)| *list == category).map(|(_, name, id)| (name.clone(), *id)).collect();
        if !more.is_empty() {
            names = Some(Names::new(names.as_ref().unwrap_or(&rewritten.names).with_more(document, category, &more)));
        }
    }
    let now = names.as_ref().unwrap_or(&rewritten.names);
    match without_purged(document, now, bytes, purged) {
        Some(fewer) => Some(fewer),
        None => names.map(|names| names.with_more(document, b"XObject", &[])),
    }
}

/// A form that was gone through, as an object of the document. Nothing for one that was not changed.
fn settle_form(document: &mut Document, entries: &Dictionary, inner: &Rewritten, painted: &mut [Option<Painted>], purged: &BTreeSet<ObjectId>, fresh: &mut HashSet<ObjectId>) -> Option<ObjectId> {
    // A form is only made anew when what it draws was changed.
    let bytes = inner.bytes.as_ref()?;
    let mut entries = entries.clone();
    if let Some(resources) = settle(document, inner, bytes, painted, purged, fresh) {
        entries.set("Resources", Object::Dictionary(resources));
    } else if !entries.has(b"Resources") {
        // A form without names of its own used those of whoever drew it; the copy says so itself.
        entries.set("Resources", Object::Dictionary(inner.names.with_more(document, b"XObject", &[])));
    }
    for key in [&b"Filter"[..], b"DecodeParms", b"Length"] {
        entries.remove(key);
    }
    Some(document.add_object(paint::stream(entries, bytes.clone())))
}

/// Looks at the pictures a changed page draws.
struct Under<'p> {
    /// The marks of the page, as it is shown.
    zones: Vec<Zone>,
    fresh: &'p HashSet<ObjectId>,
    /// A picture reaches under a mark that is not a copy made for this job.
    found: bool,
}

impl text::Pictures for Under<'_> {
    fn picture(&mut self, image: &Image<'_, '_>, placed: Affine, _blocks_before: usize) {
        let (wide, high) = (f64::from(image.width()), f64::from(image.height()));
        let corners = [(0.0, 0.0), (wide, 0.0), (wide, high), (0.0, high)].map(|(x, y)| {
            let point = placed * hayro::kurbo::Point::new(x, y);
            (point.x, point.y)
        });
        if !self.zones.iter().any(|zone| zone.meets(&corners)) {
            return;
        }
        let identity = match image {
            Image::Raster(raster) => raster.stream().obj_id(),
            Image::Stencil(stencil) => stencil.stream().obj_id(),
        };
        if !self.fresh.contains(&(identity.obj_number, u16::try_from(identity.gen_number).unwrap_or(0))) {
            self.found = true;
        }
    }
}

// --------------------------------------------------------------------------- a picture instead

/// Fill four corners in a picture of a page.
fn fill_in(pixels: &mut Pixels, corners: &Quad, colour: [u8; 3]) {
    let (width, height, channels) = (pixels.width as usize, pixels.height as usize, pixels.channels as usize);
    let data = &mut pixels.data;
    paint_over(width, height, corners, 0.5, |row, column| {
        let at = (row * width + column) * channels;
        data[at..at + 3].copy_from_slice(&colour);
        if channels == 4 {
            data[at + 3] = 255;
        }
    });
}

impl Redactor {
    /// Replace a page by a picture of itself, drawn from the file as it came, with the marks
    /// painted into the pixels. Nothing of the page is left but what the picture shows.
    #[allow(clippy::too_many_arguments)]
    fn picture_instead(&mut self, cx: &mut Context, seen: &Seen, document: &mut Document, index: usize, page: ObjectId, filled: &[Zone], reason: &str) -> Outcome<()> {
        let source = seen.page(index)?;
        let too_large = || {
            EngineError::new("TOO_LARGE_FOR_DEVICE", format!("Page {} of “{}” could not be redacted safely, and is too large to be replaced by a picture with the memory this device allows. No file was produced.", index + 1, seen.name))
                .with("file", seen.name.as_str())
                .with("page", index + 1)
        };
        let zoom = PAGE_PICTURE_DPI
            .iter()
            .map(|dpi| zoom_for(source, *dpi))
            .find(|zoom| {
                let (width, height) = pixel_size(source, *zoom);
                allowed(self.canvas.needs(source, *zoom) + width as usize * height as usize)
            })
            .ok_or_else(too_large)?;
        let cache = RenderCache::new();
        // Watched by itself: a picture of the page is only as good as what the renderer can draw of it.
        let watch = Watch::new();
        let mut pixels = self.canvas.draw(source, &cache, &watch.settings, zoom, Paper::White)?;
        if watch.missed_something() {
            self.canvas.take_back(pixels);
            return Err(EngineError::new(
                "UNSUPPORTED_FILE",
                format!(
                    "Page {} of “{}” has text or pictures this application cannot read, at or near a marked area. The page can neither be taken apart safely nor be drawn completely, so no file was produced.",
                    index + 1,
                    seen.name
                ),
            )
            .with("file", seen.name.as_str())
            .with("page", index + 1));
        }
        for zone in filled {
            fill_in(&mut pixels, &zone.corners.map(|corner| (corner.0 * zoom, corner.1 * zoom)), colour_bytes(zone.fill));
        }
        let picture = jpeg(&pixels, PAGE_PICTURE_QUALITY, Some(zoom * 72.0))?;
        self.canvas.take_back(pixels);
        let (image, _) = jpeg_object(document, picture).ok_or_else(|| EngineError::internal("the picture of a page could not be used"))?;

        // Everything the page had goes: what it drew, and its remarks with what they say.
        drop_remarks(document, page, |_| true);
        let crop = crop_box(document, page);
        let drawing = format!("q {} 0 0 {} {} {} cm /Im0 Do Q", short_number(crop.width()), short_number(crop.height()), short_number(crop.x0), short_number(crop.y0));
        let content = document.add_object(Stream::new(Dictionary::new(), drawing.into_bytes()));
        if let Ok(entries) = document.get_dictionary_mut(page) {
            entries.set("Contents", Object::Reference(content));
            entries.set("Resources", dictionary! { "XObject" => dictionary! { "Im0" => image } });
            for key in [&b"Annots"[..], b"Thumb", b"PieceInfo", b"Group", b"StructParents", b"Metadata", b"AA", b"B", b"Tabs"] {
                entries.remove(key);
            }
        }
        self.text_changed = true;
        self.pictured.push(index + 1);
        self.reasons.push(format!("page {}: {reason}", index + 1));
        let _ = cx;
        Ok(())
    }

    /// Check the pages that were changed since the last check. A page that does not pass is
    /// replaced by a picture of itself. `wanted` is what the job searched for, if it searched.
    pub fn check(&mut self, cx: &mut Context, seen: &Seen, document: &mut Document, wanted: Option<&Wanted>) -> Outcome<()> {
        while !self.waiting.is_empty() {
            let batch: Vec<Waiting> = self.waiting.drain(..self.waiting.len().min(PAGES_IN_A_CHECK)).collect();
            let passed = self.passes(cx, seen, document, &batch, wanted);
            for (waiting, passed) in batch.iter().zip(passed) {
                if let Err(reason) = passed {
                    self.picture_instead(cx, seen, document, waiting.index, waiting.page, &waiting.filled, reason)?;
                }
            }
        }
        Ok(())
    }

    /// Whether more pages wait than are checked at a time.
    pub fn check_is_due(&self) -> bool {
        self.waiting.len() >= PAGES_IN_A_CHECK
    }

    /// When all pages are done: a picture or a form that was taken out of one page may still be
    /// listed among the names of other pages, or of forms - files exist in which all pages
    /// share one list. Where it is listed and not drawn, it is taken off the list, so that it
    /// is not written into the result. Where it is drawn, outside any mark, it stays.
    pub fn forget_unused(&self, document: &mut Document) {
        if self.purged.is_empty() {
            return;
        }
        let pages: Vec<ObjectId> = document.get_pages().into_values().collect();
        for page in pages {
            let names = Names::of_page(document, page);
            let fewer = content::page_bytes(document, page).and_then(|bytes| without_purged(document, &names, &bytes, &self.purged));
            if let (Some(fewer), Ok(entries)) = (fewer, document.get_dictionary_mut(page)) {
                entries.set("Resources", Object::Dictionary(fewer));
            }
        }
        let holders: Vec<ObjectId> = document.objects.iter().filter(|(_, object)| matches!(object, Object::Stream(stream) if stream.dict.has(b"Resources"))).map(|(id, _)| *id).collect();
        for holder in holders {
            let fewer = match document.get_object(holder) {
                Ok(Object::Stream(stream)) => Names::of_form(document, stream).and_then(|names| plain(stream).and_then(|bytes| without_purged(document, &names, &bytes, &self.purged))),
                _ => None,
            };
            if let (Some(fewer), Ok(Object::Stream(stream))) = (fewer, document.get_object_mut(holder)) {
                stream.dict.set("Resources", Object::Dictionary(fewer));
            }
        }
    }

    /// Read the pages of a batch again from the file as it would be written, and say for each
    /// whether it passes - or why it does not.
    fn passes(&mut self, cx: &mut Context, seen: &Seen, document: &Document, batch: &[Waiting], wanted: Option<&Wanted>) -> Vec<Result<(), &'static str>> {
        let unread = |reason: &'static str| batch.iter().map(|_| Err(reason)).collect::<Vec<_>>();
        // The pages by themselves, with everything they use: written and read like a file.
        let pages: Vec<ObjectId> = batch.iter().map(|waiting| waiting.page).collect();
        let Ok(mut alone) = copy_pages(document, &pages, &mut cx.env) else { return unread("the page could not be set apart to be checked") };
        let read_again = |alone: &mut Document| -> Option<Pdf> {
            let mut bytes = Vec::new();
            save_pdf(alone, &mut bytes).ok()?;
            Pdf::new(bytes).ok().filter(|written| written.pages().len() == batch.len())
        };
        // Set apart like this, the pages have no layers that are switched off: their text is
        // read with everything on them showing, also what a reader would have to switch on.
        let Some(written) = read_again(&mut alone) else { return unread("the page could not be read again") };
        // To be drawn as the file draws them, they need what the file says about its layers.
        let layered = if bring_layers(document, &mut alone) {
            let Some(layered) = read_again(&mut alone) else { return unread("the page could not be read again") };
            Some(layered)
        } else {
            None
        };
        drop(alone);

        let mut answers = Vec::with_capacity(batch.len());
        for (place, waiting) in batch.iter().enumerate() {
            let after_page = &written.pages()[place];
            // While the text is read, the pictures the page draws are looked at: none that
            // reaches under a mark may be one the file came with.
            let mut under = Under { zones: waiting.filled.iter().map(|zone| if zone.width > 1.0 && zone.height > 1.0 { zone.grown(-0.25) } else { zone.clone() }).collect(), fresh: &self.fresh, found: false };
            let after = {
                let cache = InterpreterCache::new();
                text::read_seeing(after_page, &cache, &self.watch.settings, Some(&mut under))
            };
            if under.found {
                answers.push(Err("a picture was still drawn under a mark"));
                continue;
            }
            let drawn_page = layered.as_ref().map_or(after_page, |layered| &layered.pages()[place]);
            answers.push(self.page_passes(seen, waiting, drawn_page, &after, wanted));
        }
        answers
    }

    fn page_passes(&mut self, seen: &Seen, waiting: &Waiting, after_page: &hayro::hayro_syntax::page::Page<'_>, after: &PageText, wanted: Option<&Wanted>) -> Result<(), &'static str> {
        // 1. No letter is left that a mark takes out. The renderer and the reader of
        // instructions measure a letter each in their own way, and may differ by a hair about
        // one that lies just at the edge: that is not a letter left under a mark.
        for line in after.blocks.iter().flat_map(|block| &block.lines) {
            if line.chars.iter().any(|character| !character.made_up && surely_goes(&char_core(line, character), &waiting.for_text)) {
                return Err("a letter was still found under a mark");
            }
        }
        // 2. What was searched for is not found any more.
        if wanted.is_some_and(|wanted| !wanted.on_page(after).is_empty()) {
            return Err("what was searched for was still found");
        }
        // 3. Every letter that no mark came near is still there, where it was.
        let near: Vec<Zone> = waiting.for_text.iter().chain(&waiting.filled).map(|zone| zone.grown(1.0)).collect();
        let mut still: HashMap<char, Vec<(f64, f64)>> = HashMap::new();
        for character in after.blocks.iter().flat_map(|block| &block.lines).flat_map(|line| &line.chars).filter(|character| !character.made_up) {
            still.entry(character.character).or_default().push((character.origin.x, character.origin.y));
        }
        for line in waiting.before.blocks.iter().flat_map(|block| &block.lines) {
            for character in line.chars.iter().filter(|character| !character.made_up && !character.stated) {
                let (from, to) = character.whole();
                let whole = char_box(line, from, to, character.size, DESCENT, ASCENT);
                if near.iter().any(|zone| zone.meets(&whole)) || waiting.cleared.iter().any(|rect| touch(rect, &around(&whole))) {
                    continue;
                }
                let found = still.get(&character.character).is_some_and(|places| places.iter().any(|place| (place.0 - character.origin.x).abs() <= 0.75 && (place.1 - character.origin.y).abs() <= 0.75));
                if !found {
                    return Err("a letter outside the marks was no longer where it had been");
                }
            }
        }
        // 4. Drawn small, the page looks as before outside what was taken out. (With `strict`,
        // drawings that reach out of a mark go as a whole, and the page may look different there.)
        if waiting.strict {
            return Ok(());
        }
        let Ok(before_page) = seen.page(waiting.index) else { return Err("the page as it came could not be drawn") };
        let draw = |canvas: &mut Canvas, page: &hayro::hayro_syntax::page::Page<'_>, settings: &hayro::hayro_interpret::InterpreterSettings| -> Option<Pixels> {
            let cache = RenderCache::new();
            canvas.draw(page, &cache, settings, COMPARE_ZOOM, Paper::White).ok()
        };
        // What cannot be drawn is missing from both pictures alike; the watch that notes what
        // could not be read as text is not told about it.
        let drawing = Watch::new();
        let Some(was) = draw(&mut self.canvas, before_page, &drawing.settings) else { return Err("the page as it came could not be drawn") };
        // A canvas of its own for the second picture: the first is still looked at.
        let Some(is) = draw(&mut Canvas::new(), after_page, &drawing.settings) else {
            self.canvas.take_back(was);
            return Err("the page as it is now could not be drawn");
        };
        // The two pictures may differ by a pixel in size, where the size of the page falls on
        // the edge of one; what both have is compared.
        let same_size = was.width.abs_diff(is.width) <= 1 && was.height.abs_diff(is.height) <= 1;
        let (width, height) = (was.width.min(is.width) as usize, was.height.min(is.height) as usize);
        let mut different = 0usize;
        if same_size {
            // Where the page may differ: the marks, and what was taken out, a pixel or two more.
            let mut may = vec![false; width * height];
            let mut allow = |rect: &Rect| {
                let reach = |value: f64, more: f64, most: usize| ((value * COMPARE_ZOOM + more).max(0.0) as usize).min(most);
                let (from, to) = (reach(rect.x0, -2.0, width), reach(rect.x1, 3.0, width));
                for row in reach(rect.y0, -2.0, height)..reach(rect.y1, 3.0, height) {
                    may[row * width + from..row * width + to.max(from)].fill(true);
                }
            };
            waiting.filled.iter().chain(&waiting.for_text).for_each(|zone| allow(&zone.bounds));
            waiting.cleared.iter().for_each(&mut allow);
            // ... and where it may differ a little: in pictures that were packed with loss again.
            let mut lenient = vec![false; if waiting.repacked.is_empty() { 0 } else { width * height }];
            for rect in &waiting.repacked {
                let reach = |value: f64, more: f64, most: usize| ((value * COMPARE_ZOOM + more).max(0.0) as usize).min(most);
                let (from, to) = (reach(rect.x0, -1.0, width), reach(rect.x1, 2.0, width));
                for row in reach(rect.y0, -1.0, height)..reach(rect.y1, 2.0, height) {
                    lenient[row * width + from..row * width + to.max(from)].fill(true);
                }
            }
            let (was_row, is_row) = (was.width as usize * 4, is.width as usize * 4);
            for row in 0..height {
                let first = &was.data[row * was_row..row * was_row + width * 4];
                let second = &is.data[row * is_row..row * is_row + width * 4];
                for (column, (first, second)) in first.chunks_exact(4).zip(second.chunks_exact(4)).enumerate() {
                    let pixel = row * width + column;
                    let most = if lenient.get(pixel).copied().unwrap_or(false) { DIFFERENT_WHEN_REPACKED } else { CLEARLY_DIFFERENT };
                    if !may[pixel] && (0..3).any(|channel| first[channel].abs_diff(second[channel]) > most) {
                        different += 1;
                    }
                }
            }
        }
        self.canvas.take_back(was);
        if !same_size {
            return Err("the page changed its size");
        }
        if different > DIFFERENT_AT_LEAST.max(((width * height) as f64 * DIFFERENT_SHARE) as usize) {
            return Err("the page no longer looked the same outside the marks");
        }
        Ok(())
    }
}

// --------------------------------------------------------------------------- the document as a whole

/// What a document says about its layers - which are shown, which are switched off - put into
/// a document that holds some of its pages, with everything that takes. True when the document
/// has layers.
fn bring_layers(source: &Document, copy: &mut Document) -> bool {
    let Some(layers) = source.catalog().ok().and_then(|catalog| catalog.get(b"OCProperties").ok()).cloned() else { return false };
    fn collect(value: &Object, waiting: &mut Vec<ObjectId>) {
        match value {
            Object::Reference(id) => waiting.push(*id),
            Object::Array(items) => items.iter().for_each(|item| collect(item, waiting)),
            Object::Dictionary(entries) => entries.iter().for_each(|(_, value)| collect(value, waiting)),
            Object::Stream(stream) => stream.dict.iter().for_each(|(_, value)| collect(value, waiting)),
            _ => {}
        }
    }
    let mut waiting = Vec::new();
    collect(&layers, &mut waiting);
    while let Some(id) = waiting.pop() {
        if copy.objects.contains_key(&id) {
            continue;
        }
        let Ok(object) = source.get_object(id) else { continue };
        // A page is not part of what a document says about its layers.
        if object.as_dict().is_ok_and(|entries| entries.has_type(b"Page") || entries.has_type(b"Pages")) {
            continue;
        }
        collect(object, &mut waiting);
        copy.objects.insert(id, object.clone());
    }
    match copy.catalog_mut() {
        Ok(catalog) => {
            catalog.set("OCProperties", layers);
            true
        }
        Err(_) => false,
    }
}

/// The file with every layer showing, for a search that must not miss what a reader would
/// have to switch on to see: nothing for a file without layers.
pub fn with_all_layers(document: &Document) -> Option<Pdf> {
    document.catalog().ok().filter(|catalog| catalog.has(b"OCProperties"))?;
    let mut shown = document.clone();
    shown.catalog_mut().ok()?.remove(b"OCProperties");
    let mut bytes = Vec::new();
    save_pdf(&mut shown, &mut bytes).ok()?;
    drop(shown);
    Pdf::new(bytes).ok().filter(|pdf| pdf.pages().len() == document.get_pages().len())
}

/// What a document says about the order and the meaning of its text - for programs that read
/// it aloud, or take the text out - names the letters that were removed.
pub fn forget_structure(document: &mut Document) {
    if let Ok(catalog) = document.catalog_mut() {
        catalog.remove(b"StructTreeRoot");
        catalog.remove(b"MarkInfo");
    }
}

/// Take out what a document says about itself: its title, its author, the program it was made with.
pub fn forget_metadata(document: &mut Document) {
    if let Some(Object::Reference(id)) = document.trailer.remove(b"Info") {
        document.objects.remove(&id);
    }
    for object in document.objects.values_mut() {
        match object {
            Object::Dictionary(entries) => {
                entries.remove(b"Metadata");
            }
            Object::Stream(stream) => {
                stream.dict.remove(b"Metadata");
            }
            _ => {}
        }
    }
}

/// How often what was searched for stands in the file outside its pages: in the titles of
/// bookmarks, in comments, in what forms hold, in what the document says about itself.
pub fn found_elsewhere(document: &Document, wanted: &Wanted) -> usize {
    fn look(value: &Object, wanted: &Wanted, count: &mut usize, depth: usize) {
        if depth > 24 {
            return;
        }
        match value {
            Object::String(bytes, _) if bytes.len() >= 2 && bytes.len() <= 65_536 => *count += wanted.in_plain(&text::text_string(bytes)),
            Object::Array(items) => items.iter().for_each(|item| look(item, wanted, count, depth + 1)),
            Object::Dictionary(entries) => entries.iter().for_each(|(_, value)| look(value, wanted, count, depth + 1)),
            Object::Stream(stream) => stream.dict.iter().for_each(|(_, value)| look(value, wanted, count, depth + 1)),
            _ => {}
        }
    }
    let mut count = 0;
    document.objects.values().for_each(|object| look(object, wanted, &mut count, 0));
    if let Ok(Object::Dictionary(information)) = document.trailer.get(b"Info") {
        information.iter().for_each(|(_, value)| look(value, wanted, &mut count, 0));
    }
    count
}

// --------------------------------------------------------------------------- Redact PDF

/// The text the first version of this application said about every redacted file.
const DELETED_NOTE: &str = "Redacted text and image areas were deleted from the file, not just covered. Review the result before sharing it.";
/// How much larger than the text that was found its box is drawn, in points.
const AROUND_FOUND_TEXT: f64 = 0.6;

fn pages_named(pages: &[usize]) -> String {
    match pages {
        [one] => format!("Page {one}"),
        [first, second] => format!("Pages {first} and {second}"),
        many if many.len() <= 8 => {
            let listed: Vec<String> = many[..many.len() - 1].iter().map(usize::to_string).collect();
            format!("Pages {} and {}", listed.join(", "), many[many.len() - 1])
        }
        many => format!("{} pages", many.len()),
    }
}

/// What a visitor is told about pages that became pictures.
pub fn pictured_note(pages: &[usize]) -> Option<String> {
    if pages.is_empty() {
        return None;
    }
    let (was, its) = if pages.len() == 1 { ("was", "Its") } else { ("were", "Their") };
    Some(format!(
        "{} could not be taken apart safely and {was} replaced by a picture of the page with the marked areas painted over. {its} text can no longer be selected or searched.",
        pages_named(pages)
    ))
}

pub struct Redact {
    /// The boxes a visitor drew, as they came.
    boxes: Vec<Vec<(String, Value)>>,
    wanted: Wanted,
    colour: [f64; 3],
    strict: bool,
    remove_metadata: bool,
    files: usize,
    due: Option<Draft>,
    stats: Vec<(String, Value)>,
}

impl Redact {
    pub fn new(options: &Options) -> Outcome<Self> {
        let black = [0.0, 0.0, 0.0];
        let colour = parse_color(find(options, "color"), Some(black))?.unwrap_or(black);
        let wanted = Wanted::new(options, false)?;
        let invalid_list = || EngineError::invalid("The list of elements is not valid.");
        let given: &[Value] = match find(options, "elements") {
            Some(Value::List(items)) => items,
            value if crate::given(value) => return Err(invalid_list()),
            _ => &[],
        };
        if given.len() > MAX_ELEMENTS {
            return Err(EngineError::new("LIMIT_EXCEEDED", format!("A document can hold at most {MAX_ELEMENTS} added elements per task.")));
        }
        let mut boxes = Vec::with_capacity(given.len());
        for item in given {
            let Value::Map(entries) = item else { return Err(invalid_list()) };
            let kind = Element(entries).kind();
            if kind != "redact" {
                return Err(EngineError::invalid(format!("“{kind}” elements are not supported by this tool.")));
            }
            boxes.push(entries.clone());
        }
        Ok(Self { boxes, wanted, colour, strict: opt_bool(options, "strictGraphics", false), remove_metadata: opt_bool(options, "removeMetadata", true), files: 0, due: None, stats: Vec::new() })
    }
}

impl Tool for Redact {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        if self.files > 0 {
            return Err(one_file_only());
        }
        self.files += 1;
        let (mut seen, opened) = doc::open_both(cx, input, 0, true)?;
        let mut opened = opened.ok_or_else(|| EngineError::internal("the document was not kept open"))?;
        compress_plain_streams(&mut opened.document);
        let pages = opened.pages.clone();
        let total = pages.len();

        let mut by_page: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        for (position, entries) in self.boxes.iter().enumerate() {
            let number = Element(entries).page();
            if number < 1 || number as u64 > total as u64 {
                return Err(EngineError::invalid(format!("An element refers to page {number}, which does not exist.")));
            }
            by_page.entry(number as usize - 1).or_default().push(position);
        }
        if by_page.is_empty() && self.wanted.is_empty() {
            return Err(EngineError::new("NOTHING_TO_DO", "Mark at least one area or search term to redact."));
        }

        let mut redactor = Redactor::new();
        let mut shared = Shared::default();
        let mut round = Round::default();
        let (mut applied, mut touched) = (0usize, 0usize);
        let layers_on = if self.wanted.is_empty() { None } else { with_all_layers(&opened.document) };
        for (index, &page) in pages.iter().enumerate() {
            let here: &[usize] = by_page.get(&index).map_or(&[], Vec::as_slice);
            if here.is_empty() && self.wanted.is_empty() {
                continue;
            }
            if round.is_over() {
                redactor.check(cx, &seen, &mut opened.document, Some(&self.wanted))?;
                seen.forget();
                round = Round::default();
            }
            let before = redactor.read(&seen, index)?;
            round.read(&seen, index);
            let mut found = self.wanted.on_page(&before);
            if let Some(page) = layers_on.as_ref().and_then(|shown| shown.pages().get(index)) {
                // What stands on a layer that is switched off is searched as well. What both
                // readings find is taken once.
                let cache = InterpreterCache::new();
                let hidden = self.wanted.on_page(&text::read(page, &cache, &redactor.watch.settings));
                for more in hidden {
                    let known = found.iter().any(|known| known.kind == more.kind && known.quad.iter().zip(&more.quad).all(|(first, second)| (first.0 - second.0).abs() < 0.5 && (first.1 - second.1).abs() < 0.5));
                    if !known {
                        found.push(more);
                    }
                }
            }
            if here.is_empty() && found.is_empty() {
                continue;
            }

            let document = &mut opened.document;
            make_upright(document, &mut shared, page)?;
            let frame = Frame::of(document, page);
            let mut marks: Vec<Mark> = Vec::with_capacity(here.len() + found.len());
            for &position in here {
                let element = Element(&self.boxes[position]);
                let (left, top, right, bottom) = frame.shown_rect(&element)?;
                let mut mark = Mark::of_box(left, top, right, bottom, element.colour("color", Some(self.colour))?);
                if element.truthy("auto") {
                    // A box the search of the page made (`find-text`) lies exactly around the
                    // letters that were found: like those the engine finds itself it is filled
                    // a little larger than what it takes out, so that the letters next to it stay.
                    mark.grown = AROUND_FOUND_TEXT;
                }
                marks.push(mark);
            }
            marks.extend(found.iter().map(|found| Mark::of_stretch(&found.quad, Some(self.colour), AROUND_FOUND_TEXT)));
            marks.retain(Mark::counts);
            if marks.is_empty() {
                continue;
            }
            applied += marks.len();
            touched += 1;
            redactor.take_out(cx, &seen, document, index, page, &marks, before, self.strict)?;
            if redactor.check_is_due() {
                redactor.check(cx, &seen, &mut opened.document, Some(&self.wanted))?;
            }
            if index % 10 == 0 {
                cx.progress(0.8 * (index + 1) as f64 / total as f64, &format!("Redacting page {} of {total}", index + 1));
            }
        }
        if applied == 0 {
            return Err(EngineError::new("NOTHING_TO_DO", "Nothing matched the search, so nothing was redacted."));
        }
        redactor.check(cx, &seen, &mut opened.document, Some(&self.wanted))?;
        redactor.forget_unused(&mut opened.document);
        let name = seen.name.clone();
        // The file as the renderer holds it has served; it goes before the result is written.
        drop(seen);

        if redactor.text_changed {
            forget_structure(&mut opened.document);
        }
        if self.remove_metadata {
            forget_metadata(&mut opened.document);
        }
        cx.note(DELETED_NOTE);
        if let Some(note) = pictured_note(&redactor.pictured) {
            cx.note(note);
        }
        if !self.wanted.is_empty() {
            // Text the renderer could not read was not searched.
            redactor.watch.tell(cx, &name, "what the search looked through");
        }
        if !self.wanted.is_empty() {
            match found_elsewhere(&opened.document, &self.wanted) {
                0 => {}
                places => cx.note(format!(
                    "What was searched for also stands in {} of the file outside its pages - in bookmarks, comments, form fields or document properties. {} not changed: check before you share the file.",
                    if places == 1 { "one place".to_string() } else { format!("{places} places") },
                    if places == 1 { "It was" } else { "They were" }
                )),
            }
        }
        cx.progress(0.9, "Writing the redacted PDF");
        self.stats = vec![
            ("pages".to_string(), Value::from(total)),
            ("redactions".to_string(), Value::from(applied)),
            ("pagesAffected".to_string(), Value::from(touched)),
            ("metadataRemoved".to_string(), Value::from(self.remove_metadata)),
            ("pagesAsPictures".to_string(), Value::from(redactor.pictured.len())),
            // For whoever looks into why a page could not be taken apart: said in a report, not to the visitor.
            ("pagesAsPicturesWhy".to_string(), Value::List(redactor.reasons.iter().take(50).map(|reason| Value::from(reason.as_str())).collect())),
        ];
        let seal = cx.keep(&opened);
        self.due = Some(Draft { name: format!("{}-redacted.pdf", stem(&name)), document: opened.document, pages: total, extra: Vec::new(), seal });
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

// --------------------------------------------------------------------------- the question before redacting

/// A search that answers with at most this many places.
const MOST_PLACES: usize = 3000;
/// What was found is shown with at most this many characters.
const LONGEST_SHOWN: usize = 120;

/// Where a phrase, or a kind of text, stands in a file: what the page for redacting asks
/// before anything is redacted, to show the places for review. It answers with facts, not
/// with a file.
pub struct FindText {
    wanted: Wanted,
    files: usize,
    stats: Vec<(String, Value)>,
}

impl FindText {
    pub fn new(options: &Options) -> Outcome<Self> {
        let wanted = Wanted::new(options, true)?;
        if wanted.is_empty() {
            return Err(EngineError::invalid("Type some text to search for, or choose a pattern."));
        }
        Ok(Self { wanted, files: 0, stats: Vec::new() })
    }
}

impl Tool for FindText {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        if self.files > 0 {
            return Err(one_file_only());
        }
        self.files += 1;
        let (mut seen, opened) = doc::open_both(cx, input, 0, true)?;
        // A file with layers is searched with all of them showing as well: what a search misses
        // because its layer is switched off would stay in the file.
        let layers_on = opened.as_ref().and_then(|opened| with_all_layers(&opened.document));
        drop(opened);
        let watch = Watch::new();
        let total = seen.page_count();
        let mut places: Vec<Value> = Vec::new();
        let (mut truncated, mut has_text) = (false, false);
        let mut round = Round::default();
        'pages: for index in 0..total {
            if round.is_over() {
                seen.forget();
                round = Round::default();
            }
            let text = {
                let cache = InterpreterCache::new();
                text::read(seen.page(index)?, &cache, &watch.settings)
            };
            round.read(&seen, index);
            has_text = has_text || text.has_text();
            let (width, height) = (text.width.max(1.0), text.height.max(1.0));
            let mut all = self.wanted.on_page(&text);
            if let Some(page) = layers_on.as_ref().and_then(|shown| shown.pages().get(index)) {
                let cache = InterpreterCache::new();
                let hidden = text::read(page, &cache, &watch.settings);
                has_text = has_text || hidden.has_text();
                for more in self.wanted.on_page(&hidden) {
                    let known = all.iter().any(|known| known.kind == more.kind && known.quad.iter().zip(&more.quad).all(|(first, second)| (first.0 - second.0).abs() < 0.5 && (first.1 - second.1).abs() < 0.5));
                    if !known {
                        all.push(more);
                    }
                }
            }
            for found in all {
                let around = around(&found.quad);
                // Within the page, in parts of it: left, top, width, height.
                let (left, top) = (around.x0.clamp(0.0, width), around.y0.clamp(0.0, height));
                let (right, bottom) = (around.x1.clamp(0.0, width), around.y1.clamp(0.0, height));
                places.push(Value::Map(vec![
                    ("page".to_string(), Value::from(index + 1)),
                    ("rect".to_string(), Value::List(vec![Value::Float(left / width), Value::Float(top / height), Value::Float((right - left) / width), Value::Float((bottom - top) / height)])),
                    ("text".to_string(), Value::from(found.text.chars().take(LONGEST_SHOWN).collect::<String>())),
                    ("kind".to_string(), Value::from(found.kind.as_str())),
                ]));
                if places.len() >= MOST_PLACES {
                    truncated = true;
                    break 'pages;
                }
            }
            if index % 20 == 0 {
                cx.progress((index + 1) as f64 / total as f64, &format!("Searching page {} of {total}", index + 1));
            }
        }
        watch.tell(cx, &seen.name, "what the search looked through");
        self.stats = vec![("matches".to_string(), Value::List(places)), ("truncated".to_string(), Value::from(truncated)), ("hasText".to_string(), Value::from(has_text))];
        Ok(())
    }

    fn next(&mut self, _cx: &mut Context) -> Outcome<Option<Draft>> {
        Ok(None)
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(one_file_only());
        }
        Ok(std::mem::take(&mut self.stats))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(first: f64, second: f64) -> bool {
        (first - second).abs() < 1e-9
    }

    /// An upright zone, in coordinates that grow upwards like those of a page.
    fn zone(x0: f64, y0: f64, x1: f64, y1: f64) -> Zone {
        Zone::new([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], Some([0.0, 0.0, 0.0])).unwrap()
    }

    /// A document with the font Helvetica under the name F1, and what a page of it would name.
    fn with_helvetica() -> (Document, Dictionary) {
        let mut document = Document::with_version("1.7");
        let font = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" });
        (document, dictionary! { "Font" => dictionary! { "F1" => font } })
    }

    /// Go through instructions as the page itself, with these zones for letters and for everything else.
    fn gone_through(document: &Document, resources: &Dictionary, bytes: &[u8], zones: &[Zone], strict: bool) -> (Rewritten, usize, Vec<ObjectId>, Option<&'static str>) {
        let mut fonts = Fonts::default();
        let mut work = Work { document, fonts: &mut fonts, for_text: zones, for_all: zones, strict, orders: Vec::new(), purged: Vec::new(), cleared: Vec::new(), letters: 0, left_under: None };
        let rewritten = work.stream(bytes, &Names::new(resources.clone()), State::new(IDENTITY), 0, true);
        (rewritten, work.letters, work.purged, work.left_under)
    }

    fn operators(bytes: &[u8]) -> Vec<String> {
        lex(bytes).pieces.into_iter().map(|piece| piece.operation.operator).collect()
    }

    fn text_of(bytes: &[u8]) -> String {
        String::from_utf8_lossy(bytes).into_owned()
    }

    #[test]
    fn marks_are_filled_with_few_words() {
        let red = Some([1.0, 0.0, 0.0]);
        let upright = zone(10.0, 20.0, 110.0, 32.5);
        // The same rectangle told from another corner, as on a page that was turned.
        let turned = Zone::new([(110.0, 40.0), (110.0, 52.0), (10.0, 52.0), (10.0, 40.0)], Some([0.0, 0.0, 0.0])).unwrap();
        let slanted = Zone::new([(0.0, 0.0), (20.0, 20.0), (10.0, 30.0), (-10.0, 10.0)], red).unwrap();
        let empty = Zone::new([(0.0, 0.0), (5.0, 0.0), (5.0, 5.0), (0.0, 5.0)], None).unwrap();
        let drawn = boxes(&[upright, turned, empty.clone(), slanted]);
        assert_eq!(text_of(&drawn), "q\n0 0 0 rg\n10 20 100 12.5 re f\n10 40 100 12 re f\n1 0 0 rg\n0 0 m 20 20 l 10 30 l -10 10 l h f\nQ\n");
        assert_eq!(operators(&drawn), ["q", "rg", "re", "f", "re", "f", "rg", "m", "l", "l", "l", "h", "f", "Q"]);
        assert!(boxes(&[empty]).is_empty(), "a place that is only emptied draws nothing");
    }

    #[test]
    fn zones_hold_what_lies_in_them_at_any_angle() {
        let upright = zone(10.0, 10.0, 110.0, 60.0);
        assert!(upright.holds((50.0, 30.0)) && upright.holds((10.0, 10.0)) && !upright.holds((5.0, 30.0)) && !upright.holds((50.0, 61.0)));
        let half_in: Quad = [(100.0, 20.0), (100.0, 30.0), (120.0, 30.0), (120.0, 20.0)];
        assert!(close(upright.share_of(&half_in), 0.5));
        assert!(upright.meets(&half_in) && !upright.covers(&half_in));
        assert!(upright.covers(&[(20.0, 20.0), (20.0, 30.0), (40.0, 30.0), (40.0, 20.0)]));
        assert!(!upright.meets(&[(200.0, 20.0), (200.0, 30.0), (220.0, 30.0), (220.0, 20.0)]));
        // A zone that lies inside what is asked about meets it, though no corner of that lies in the zone.
        assert!(upright.meets(&[(0.0, 0.0), (0.0, 100.0), (200.0, 100.0), (200.0, 0.0)]));
        let larger = upright.grown(2.0);
        assert!(larger.holds((9.0, 9.0)) && larger.holds((111.5, 61.5)) && !larger.holds((113.0, 30.0)));

        // A stretch of text that runs up at 45 degrees: 20 long, 10 high.
        let step = std::f64::consts::FRAC_1_SQRT_2;
        let slanted = Zone::new([(0.0, 0.0), (20.0 * step, 20.0 * step), (20.0 * step - 10.0 * step, 20.0 * step + 10.0 * step), (-10.0 * step, 10.0 * step)], None).unwrap();
        assert!(close(slanted.width, 20.0) && close(slanted.height, 10.0));
        assert!(slanted.holds((3.0, 10.0)), "the middle of the stretch");
        // In the upright rectangle around the stretch, and yet not in the stretch.
        assert!(!slanted.holds((12.0, 2.0)) && touch(&slanted.bounds, &Rect { x0: 11.0, y0: 1.0, x1: 13.0, y1: 3.0 }));
        assert!(Zone::new([(0.0, 0.0), (0.0, 0.0), (5.0, 5.0), (5.0, 5.0)], None).is_none(), "no area, no zone");

        // A mark is a zone in the page as it is shown; one that is found text is filled a little larger.
        let found = Mark::of_stretch(&[(10.0, 20.0), (60.0, 20.0), (10.0, 32.0), (60.0, 32.0)], None, 0.6);
        assert_eq!(found.corners, [(10.0, 20.0), (60.0, 20.0), (60.0, 32.0), (10.0, 32.0)]);
        assert!(found.counts() && !Mark::of_box(0.0, 0.0, 0.4, 50.0, None).counts());
    }

    #[test]
    fn a_letter_goes_when_its_middle_or_a_quarter_of_it_is_covered() {
        // A letter of 10 points, 6 wide, on a baseline at 100: its box reaches from 97.5 to 109.5,
        // what counts of it from 98.5 to 107.5.
        let letter: Quad = [(50.0, 97.5), (50.0, 109.5), (56.0, 109.5), (56.0, 97.5)];
        let counted = core(&letter);
        assert!(close(counted[0].1, 98.5) && close(counted[1].1, 107.5) && close(counted[3].0, 56.0));
        // From the right: a sixth of it is not enough, three tenths are.
        assert!(!goes(&counted, &[zone(55.0, 90.0, 70.0, 120.0)]));
        assert!(goes(&counted, &[zone(54.2, 90.0, 70.0, 120.0)]));
        // Its middle alone is enough, however thin the mark.
        assert!(goes(&counted, &[zone(52.9, 102.9, 53.1, 103.1)]));
        // A mark on the line above that reaches a point into the room over the letters takes
        // nothing; one that reaches down into the letters does.
        assert!(!goes(&counted, &[zone(0.0, 106.5, 200.0, 121.5)]));
        assert!(goes(&counted, &[zone(0.0, 104.0, 200.0, 121.5)]));
        // ... and what is read again afterwards is only called left over when it clearly is.
        assert!(!surely_goes(&counted, &[zone(54.2, 90.0, 70.0, 120.0)]));
        assert!(surely_goes(&counted, &[zone(52.0, 90.0, 70.0, 120.0)]));
        assert!(!surely_goes(&counted, &[zone(52.9, 90.0, 53.1, 120.0)]), "a mark as thin as a hair");
    }

    #[test]
    fn text_is_written_again_without_the_letters_that_go() {
        let (document, resources) = with_helvetica();
        let names = Names::new(resources);
        let shown = |content: &str, gone: &[usize]| -> String {
            let lexed = lex(content.as_bytes());
            let mut machine = Machine::new(State::new(IDENTITY));
            let mut fonts = Fonts::default();
            let mut out = String::new();
            for piece in &lexed.pieces {
                if let Step::Text(letters) = machine.step(&document, &names, &mut fonts, &piece.operation) {
                    let flags: Vec<bool> = (0..letters.len()).map(|index| gone.contains(&index)).collect();
                    out = text_of(&shown_without(&piece.operation, &letters, &flags));
                }
            }
            out
        };
        // "e" and "l" are 556 and 222 thousandths wide: the gap they leave is as wide as they were.
        assert_eq!(shown("BT /F1 10 Tf (Hello) Tj ET", &[1, 2]), "[(H)-778 (lo)] TJ");
        assert_eq!(shown("BT /F1 10 Tf (Hello) Tj ET", &[0, 1, 2, 3, 4]), "[-2278 ] TJ");
        assert_eq!(shown("BT /F1 10 Tf <48656C6C6F> Tj ET", &[1, 2]), "[<48>-778 <6C6F>] TJ");
        // A move the file asks for between two strings is added to the gap.
        assert_eq!(shown("BT /F1 10 Tf [(AB) -100 (CD)] TJ ET", &[1, 2]), "[(A)-1489 (D)] TJ");
        assert_eq!(shown("BT /F1 10 Tf [(AB) -100 (CD)] TJ ET", &[]), "[(AB)-100 (CD)] TJ");
        // The next line, and the gaps between letters and words that are asked for: 1 point more
        // after every letter, 3 more after a space - 100 and 300 thousandths at this size.
        assert_eq!(shown("BT /F1 10 Tf 12 TL (a b) ' ET", &[1]), "T* [(a)-278 (b)] TJ");
        assert_eq!(shown("BT /F1 10 Tf 12 TL 3 1 (a b) \" ET", &[1]), "3 Tw 1 Tc T* [(a)-678 (b)] TJ");
        // Brackets and backslashes stay what they are.
        assert_eq!(shown("BT /F1 10 Tf (a\\(b\\)\\\\c) Tj ET", &[0]), "[-556 (\\(b\\)\\\\c)] TJ");
    }

    #[test]
    fn what_a_page_draws_under_a_mark_is_taken_out() {
        let (document, resources) = with_helvetica();
        // "Secret " is 31.68 points wide from 50 on; the mark ends at 82, the word after it stays.
        let bytes = b"q BT /F1 10 Tf 50 100 Td (Secret word) Tj ET 0 0 1 rg 50 80 20 10 re f\n200 80 20 10 re f Q % the end";
        let marks = [zone(45.0, 75.0, 82.0, 115.0)];
        let (rewritten, letters, purged, left) = gone_through(&document, &resources, bytes, &marks, false);
        assert_eq!((letters, purged.len(), left), (7, 0, None));
        let now = rewritten.bytes.unwrap();
        assert_eq!(text_of(&now), "q BT /F1 10 Tf 50 100 Td [-3168 (word)] TJ ET 0 0 1 rg    \n200 80 20 10 re f Q % the end", "what stays is copied as it stands");
        assert_eq!(operators(&now), ["q", "BT", "Tf", "Td", "TJ", "ET", "rg", "re", "f", "Q"]);
        // No mark near anything: not a byte changes.
        let (untouched, letters, _, _) = gone_through(&document, &resources, bytes, &[zone(400.0, 400.0, 500.0, 500.0)], false);
        assert!(untouched.bytes.is_none() && letters == 0);
    }

    #[test]
    fn drawings_go_when_they_are_covered_or_with_strict_when_they_are_touched() {
        let (document, resources) = with_helvetica();
        let bytes = b"0 0 100 10 re f 60 0 m 60 50 l S";
        // The mark covers neither the bar nor the line, and touches both.
        let marks = [zone(40.0, 0.0, 70.0, 20.0)];
        let (kept, ..) = gone_through(&document, &resources, bytes, &marks, false);
        assert!(kept.bytes.is_none());
        let (strict, ..) = gone_through(&document, &resources, bytes, &marks, true);
        assert_eq!(operators(&strict.bytes.unwrap()), Vec::<String>::new());
        // A path that also says where what follows may be drawn keeps saying so; it is no longer painted.
        let clipping = b"q 0 0 10 10 re W f 0 0 5 5 re W n Q";
        let (rewritten, ..) = gone_through(&document, &resources, clipping, &[zone(-5.0, -5.0, 50.0, 50.0)], false);
        assert_eq!(text_of(&rewritten.bytes.unwrap()), "q 0 0 10 10 re W n 0 0 5 5 re W n Q");
    }

    #[test]
    fn what_a_file_states_about_removed_text_goes_with_it() {
        let (mut document, mut resources) = with_helvetica();
        let stated = document.add_object(dictionary! { "ActualText" => Object::string_literal("Secret"), "MCID" => 3 });
        let layer = document.add_object(dictionary! { "Type" => "OCG", "Name" => Object::string_literal("Layer") });
        resources.set("Properties", dictionary! { "P1" => stated, "MC0" => layer });
        let marks = [zone(45.0, 95.0, 300.0, 112.0)];
        let through = |bytes: &[u8]| text_of(&gone_through(&document, &resources, bytes, &marks, false).0.bytes.unwrap());
        let inline = through(b"/Span <</ActualText (Secret) /Lang (en)>> BDC BT /F1 10 Tf 50 100 Td (Secret) Tj ET EMC");
        assert!(inline.starts_with("/Span <</Lang(en)>> BDC BT") && !inline.contains("Secret"), "{inline}");
        let named = through(b"/Span /P1 BDC BT /F1 10 Tf 50 100 Td (Secret) Tj ET EMC");
        assert!(named.starts_with("/Span BMC BT") && !named.contains("Secret"), "{named}");
        // A layer is no statement about text: it stays what it is.
        let layered = through(b"/OC /MC0 BDC BT /F1 10 Tf 50 100 Td (Secret) Tj ET EMC");
        assert!(layered.starts_with("/OC /MC0 BDC BT") && !layered.contains("Secret"), "{layered}");
        // Where no letter goes, nothing is touched.
        let elsewhere = gone_through(&document, &resources, b"/Span <</ActualText (Public)>> BDC BT /F1 10 Tf 50 500 Td (Public) Tj ET EMC", &marks, false);
        assert!(elsewhere.0.bytes.is_none());
    }

    #[test]
    fn forms_are_gone_into_and_copied_when_they_change() {
        let (mut document, mut resources) = with_helvetica();
        let font = resources.get(b"Font").unwrap().clone();
        let form = |document: &mut Document, content: &[u8]| {
            document.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 200.into(), 50.into()], "Resources" => dictionary! { "Font" => font.clone() } }, content.to_vec()).with_compression(false))
        };
        let with_text = form(&mut document, b"BT /F1 10 Tf 10 20 Td (Secret) Tj ET");
        let covered = form(&mut document, b"0 0 200 50 re f");
        resources.set("XObject", dictionary! { "Fm1" => with_text, "Fm2" => covered, "Rd1" => covered });
        // The first form is drawn twice: at 100/100, where the mark is, and at 100/400.
        let bytes = b"q 1 0 0 1 100 100 cm /Fm1 Do Q q 1 0 0 1 100 400 cm /Fm1 Do Q q 1 0 0 1 120 105 cm 0.1 0 0 0.1 0 0 cm /Fm2 Do Q";
        let marks = [zone(105.0, 100.0, 160.0, 135.0)];
        let (rewritten, letters, purged, left) = gone_through(&document, &resources, bytes, &marks, false);
        assert_eq!((letters, left), (6, None));
        assert_eq!(purged, vec![with_text, covered]);
        // The form under the mark is drawn as a copy under a name that was free; the same form
        // elsewhere stays the form it was; the small one the mark covers is not drawn any more.
        assert_eq!(text_of(rewritten.bytes.as_ref().unwrap()), "q 1 0 0 1 100 100 cm /Rd2 Do Q q 1 0 0 1 100 400 cm /Fm1 Do Q q 1 0 0 1 120 105 cm 0.1 0 0 0.1 0 0 cm   Q");
        let [(name, Made::Form { inner, .. })] = rewritten.made.as_slice() else { panic!("one form was made") };
        assert_eq!(name, b"Rd2");
        assert_eq!(text_of(inner.bytes.as_ref().unwrap()), "BT /F1 10 Tf 10 20 Td [-2890 ] TJ ET");

        // Put into the document: the copy is there, and the names of the page no longer list
        // the form that is not drawn any more - but still the one that is.
        let mut fresh = HashSet::new();
        let purged: BTreeSet<ObjectId> = purged.into_iter().collect();
        let names = settle(&mut document, &rewritten, bytes, &mut [], &purged, &mut fresh).unwrap();
        let listed = names.get(b"XObject").unwrap().as_dict().unwrap();
        let mut names_now: Vec<String> = listed.iter().map(|(name, _)| text_of(name)).collect();
        names_now.sort();
        assert_eq!(names_now, ["Fm1", "Rd2"]);
        let copy = listed.get(b"Rd2").unwrap().as_reference().unwrap();
        let Object::Stream(copy) = document.get_object(copy).unwrap() else { panic!() };
        assert_eq!(text_of(&copy.content), "BT /F1 10 Tf 10 20 Td [-2890 ] TJ ET");
        assert!(copy.dict.has(b"BBox") && copy.dict.has(b"Resources"));
    }

    #[test]
    fn a_page_that_leaves_things_open_is_closed() {
        let (document, resources) = with_helvetica();
        // Restores what was never saved, saves twice without restoring, and never ends its text.
        let bytes = b"Q q q BT /F1 10 Tf 50 100 Td (x) Tj";
        let (rewritten, ..) = gone_through(&document, &resources, bytes, &[zone(400.0, 400.0, 500.0, 500.0)], false);
        assert_eq!(text_of(&rewritten.bytes.unwrap()), "  q q BT /F1 10 Tf 50 100 Td (x) Tj\nET\nQ\nQ");
    }

    #[test]
    fn text_that_cannot_be_measured_may_not_reach_a_mark() {
        let (mut document, mut resources) = with_helvetica();
        // A font whose table of characters is not in the file: nobody here knows how wide its letters are.
        let descendant = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "CIDFontType2", "BaseFont" => "Heiti" });
        let unknown = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type0", "BaseFont" => "Heiti", "Encoding" => "UniGB-UTF16-H", "DescendantFonts" => vec![Object::Reference(descendant)] });
        let downwards = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type0", "BaseFont" => "Heiti", "Encoding" => "UniGB-UTF16-V", "DescendantFonts" => vec![Object::Reference(descendant)] });
        let fonts = resources.get_mut(b"Font").unwrap().as_dict_mut().unwrap();
        fonts.set("F9", unknown);
        fonts.set("F8", downwards);
        // Four bytes at 10 points from 50/100: at most 48 points along the line.
        let bytes = b"BT /F9 10 Tf 50 100 Td <7B804F53> Tj ET";
        let left = |bytes: &[u8], mark: Zone| gone_through(&document, &resources, bytes, &[mark], false).3;
        assert!(left(bytes, zone(80.0, 95.0, 90.0, 110.0)).is_some(), "within reach");
        assert!(left(bytes, zone(110.0, 95.0, 120.0, 110.0)).is_none(), "beyond what four bytes can reach");
        assert!(left(bytes, zone(50.0, 60.0, 60.0, 80.0)).is_none(), "below a line that runs along");
        // The same in a font that writes downwards reaches down, not along.
        let down = b"BT /F8 10 Tf 50 100 Td <7B804F53> Tj ET";
        assert!(left(down, zone(50.0, 60.0, 60.0, 80.0)).is_some());
        assert!(left(down, zone(80.0, 95.0, 90.0, 110.0)).is_none());
        // Text that can be measured, behind text that cannot: where it starts is not known.
        let behind = b"BT /F9 10 Tf 50 100 Td <7B804F53> Tj /F1 10 Tf (ab) Tj ET";
        assert!(left(behind, zone(105.0, 95.0, 108.0, 110.0)).is_some());
        // ... until the place of the text is set anew.
        let anew = b"BT /F9 10 Tf 50 100 Td <7B804F53> Tj /F1 10 Tf 1 0 0 1 300 100 Tm (ab) Tj ET";
        assert!(left(anew, zone(305.0, 95.0, 308.0, 110.0)).is_none());
        let (rewritten, letters, ..) = gone_through(&document, &resources, anew, &[zone(299.0, 95.0, 306.0, 110.0)], false);
        assert_eq!(letters, 1);
        assert!(text_of(&rewritten.bytes.unwrap()).ends_with("[-556 (b)] TJ ET"));
    }

    #[test]
    fn a_picture_inside_the_instructions_is_all_or_nothing() {
        let (document, resources) = with_helvetica();
        let bytes = b"q 100 0 0 50 200 300 cm BI /W 2 /H 2 /BPC 8 /CS /G ID abcd\nEI Q";
        let (covered, ..) = gone_through(&document, &resources, bytes, &[zone(190.0, 290.0, 310.0, 360.0)], false);
        assert_eq!(text_of(&covered.bytes.unwrap()), "q 100 0 0 50 200 300 cm   Q");
        let (_, _, _, left) = gone_through(&document, &resources, bytes, &[zone(250.0, 290.0, 310.0, 360.0)], false);
        assert!(left.is_some(), "half of it cannot be taken out here");
        let (apart, _, _, left) = gone_through(&document, &resources, bytes, &[zone(0.0, 0.0, 50.0, 50.0)], false);
        assert!(apart.bytes.is_none() && left.is_none());
    }

    #[test]
    fn remarks_under_a_mark_go_with_what_they_say() {
        let mut document = Document::with_version("1.7");
        let tree = document.new_object_id();
        let page = document.new_object_id();
        let rect = |x0: i64, y0: i64, x1: i64, y1: i64| Object::Array(vec![x0.into(), y0.into(), x1.into(), y1.into()]);
        let link = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Link", "Rect" => rect(100, 100, 200, 120), "A" => dictionary! { "S" => "URI", "URI" => Object::string_literal("https://example.com/secret") } });
        let note = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Text", "Rect" => rect(150, 110, 170, 130), "Contents" => Object::string_literal("the secret") });
        let window = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Popup", "Rect" => rect(400, 400, 500, 500), "Parent" => note });
        let answer = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Text", "Rect" => rect(420, 600, 440, 620), "IRT" => note, "Contents" => Object::string_literal("about the secret") });
        let field = document.new_object_id();
        let widget = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "Rect" => rect(100, 90, 300, 110), "Parent" => field, "AP" => dictionary! {} });
        let elsewhere = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "Rect" => rect(100, 700, 300, 720), "Parent" => field, "AP" => dictionary! {} });
        document.objects.insert(field, Object::Dictionary(dictionary! { "FT" => "Tx", "T" => Object::string_literal("name"), "V" => Object::string_literal("Dana Whitfield"), "Kids" => vec![Object::Reference(widget), Object::Reference(elsewhere)] }));
        let far = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Square", "Rect" => rect(400, 700, 500, 750) });
        // A highlight on two lines: the mark lies between them, inside the rectangle around both.
        let quads: Vec<Object> = [50, 320, 90, 320, 50, 310, 90, 310, 50, 220, 90, 220, 50, 210, 90, 210].iter().map(|value| Object::Integer(*value)).collect();
        let highlight = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Highlight", "Rect" => rect(50, 210, 90, 320), "QuadPoints" => quads });
        let listed: Vec<Object> = [link, note, window, answer, widget, elsewhere, far, highlight].iter().map(|id| Object::Reference(*id)).collect();
        document.objects.insert(page, Object::Dictionary(dictionary! { "Type" => "Page", "Parent" => tree, "Annots" => listed }));
        document.objects.insert(tree, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![Object::Reference(page)] }));
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree, "AcroForm" => dictionary! { "Fields" => vec![Object::Reference(field)] } });
        document.trailer.set("Root", catalog);

        let marks = [zone(95.0, 95.0, 180.0, 125.0), zone(40.0, 250.0, 100.0, 280.0)];
        let cleared = drop_remarks(&mut document, page, |rect| marks.iter().any(|zone| zone.meets_rect(rect)));
        assert_eq!(cleared.len(), 3, "the link, the note and the field");
        let kept: Vec<ObjectId> = document.get_dictionary(page).unwrap().get(b"Annots").unwrap().as_array().unwrap().iter().map(|item| item.as_reference().unwrap()).collect();
        assert_eq!(kept, vec![elsewhere, far, highlight], "the window and the answer went with their note");
        for gone in [link, note, window, answer, widget] {
            assert!(document.get_dictionary(gone).unwrap().is_empty(), "nothing of it is left to be read");
        }
        // What was filled into the field is gone - also where the same field shows elsewhere.
        let field = document.get_dictionary(field).unwrap();
        assert!(!field.has(b"V") && field.has(b"T"));
        assert_eq!(field.get(b"Kids").unwrap().as_array().unwrap(), &vec![Object::Reference(elsewhere)]);
        assert!(!document.get_dictionary(elsewhere).unwrap().has(b"AP"));
        // No remark under any mark: nothing changes.
        assert!(drop_remarks(&mut document, page, |_| false).is_empty());
    }

    #[test]
    fn names_of_what_was_taken_out_are_taken_off_the_lists_that_do_not_use_them() {
        let mut document = Document::with_version("1.7");
        let picture = |document: &mut Document| document.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 1, "Height" => 1 }, vec![0]).with_compression(false));
        let (taken, stays) = (picture(&mut document), picture(&mut document));
        let borrowing = document.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 1.into(), 1.into()] }, b"/Im1 Do".to_vec()).with_compression(false));
        let group = document.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Form" }, Vec::new()).with_compression(false));
        let names = Names::new(dictionary! {
            "XObject" => dictionary! { "Im1" => taken, "Im2" => stays, "Fm1" => borrowing },
            "ExtGState" => dictionary! { "G1" => dictionary! { "SMask" => dictionary! { "S" => "Luminosity", "G" => group } }, "G2" => dictionary! { "CA" => 1 } },
        });
        let purged: BTreeSet<ObjectId> = [taken, group].into_iter().collect();
        let listed = |resources: &Dictionary, category: &[u8]| -> Vec<String> {
            let mut names: Vec<String> = resources.get(category).unwrap().as_dict().unwrap().iter().map(|(name, _)| text_of(name)).collect();
            names.sort();
            names
        };
        // Neither the picture nor the settings with the mask are used any more: both go.
        let fewer = without_purged(&document, &names, b"/G2 gs /Im2 Do", &purged).unwrap();
        assert_eq!(listed(&fewer, b"XObject"), ["Fm1", "Im2"]);
        assert_eq!(listed(&fewer, b"ExtGState"), ["G2"]);
        // Still drawn elsewhere on the page, outside any mark: it stays.
        assert!(without_purged(&document, &names, b"/G1 gs /Im1 Do /Im2 Do", &purged).is_none());
        // A form without names of its own may draw anything under the names of the page.
        assert!(without_purged(&document, &names, b"/Fm1 Do", &purged).is_none());
        // Instructions that cannot be read to their end: nothing is concluded from them.
        assert!(without_purged(&document, &names, b"/Im2 Do ) (", &purged).is_none());
        assert!(without_purged(&document, &names, b"/Im2 Do", &BTreeSet::new()).is_none());
    }

    #[test]
    fn pixels_under_a_mark_are_painted_over() {
        // A picture of 10 by 10 pixels, drawn 100 points wide and high at 200/300; the mark
        // covers its left half.
        let mut touched = vec![false; 100];
        let placed = Matrix([100.0, 0.0, 0.0, 100.0, 200.0, 300.0]);
        let onto_square = inverse(&placed).unwrap();
        let mark = zone(190.0, 290.0, 250.0, 410.0);
        let corners = mark.corners.map(|point| {
            let (x, y) = onto_square.apply(point.0, point.1);
            (x * 10.0, (1.0 - y) * 10.0)
        });
        paint_over(10, 10, &corners, 0.75, |row, column| touched[row * 10 + column] = true);
        for row in 0..10 {
            // Five columns, and the one the edge of the mark grazes.
            let painted: Vec<usize> = (0..10).filter(|column| touched[row * 10 + column]).collect();
            assert_eq!(painted, [0, 1, 2, 3, 4, 5], "row {row}");
        }
        // Bits as a PDF packs them.
        assert_eq!(one_bit_rows(10, 2, |pixel| pixel % 10 < 3), [0b1110_0000, 0, 0b1110_0000, 0]);
        assert_eq!(colour_bytes(None), [255, 255, 255]);
        assert_eq!(colour_bytes(Some([0.0, 0.5, 1.0])), [0, 128, 255]);
    }

    #[test]
    fn what_a_visitor_is_told_about_pages_that_became_pictures() {
        assert_eq!(pictured_note(&[]), None);
        assert!(pictured_note(&[3]).unwrap().starts_with("Page 3 could not be taken apart safely and was replaced"));
        assert!(pictured_note(&[3, 5]).unwrap().starts_with("Pages 3 and 5 could not be taken apart safely and were replaced"));
        assert!(pictured_note(&[1, 2, 4]).unwrap().starts_with("Pages 1, 2 and 4 could"));
        assert!(pictured_note(&(1..=12).collect::<Vec<_>>()).unwrap().starts_with("12 pages could"));
    }
}
