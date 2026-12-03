//! PDF to HTML: the text and the pictures of a PDF as one web page.
//!
//! Two kinds of page. "Layout" puts every line of text and every picture where the PDF has it,
//! on sheets of the PDF's size. "Flow" gives the text as paragraphs and headings that fit any
//! screen, with the pictures in between. Either way the result is one file: pictures are
//! written into it.
//!
//! What is carried over is text and pictures. Lines, frames and drawings made of shapes are
//! not: a web page has no simple way to hold them, and the engine this one replaces left them
//! out as well.

use std::collections::HashMap;

use hayro::hayro_interpret::util::TransformExt;
use hayro::hayro_interpret::{Image, InterpreterCache};
use hayro::kurbo::Affine;
use paperloom_core::images::inspect_jpeg;
use paperloom_core::lopdf::{Document, ObjectId};
use paperloom_core::metadata::read_metadata;
use paperloom_core::options::{opt_bool, opt_str, Options};
use paperloom_core::pages::Matrix;
use paperloom_core::session::{Context, Draft, Made, Tool};
use paperloom_core::{stem, EngineError, InputFile, Outcome, Value};

use crate::content::{self, Font, Fonts, Letter, Look, Names, State, Visitor};
use crate::doc::{self, Round, Watch};
use crate::draw::Pixels;
use crate::encode::{jpeg, png, Rows};
use crate::text::{self, Block, Char, Line, PageText, Pictures};
use crate::to_images::combined;

pub const HTML_MIME: &str = "text/html";

/// A picture with more pixels than this is left out.
const MOST_PIXELS: u64 = 40_000_000;
/// The quality of pictures that are written anew as JPEG, of 100.
const QUALITY: u8 = 88;
/// How far above its baseline the box of a line starts, in parts of the size of its letters.
const ABOVE: f64 = 0.95;

const LAYOUT_CSS: &str = "
body { margin: 0; padding: 24px 0; background: #e9ebf2; font-family: sans-serif; }
.page { position: relative; margin: 0 auto 24px; background: #fff; box-shadow: 0 1px 6px rgba(20, 20, 40, .25); overflow: hidden; }
.page p { position: absolute; margin: 0; white-space: nowrap; text-align-last: justify; }
.page img { position: absolute; }
";
const FLOW_CSS: &str = "
body { margin: 0; background: #f4f5f9; font-family: Georgia, 'Times New Roman', serif; color: #1b1b22; }
main { max-width: 46rem; margin: 0 auto; padding: 2.5rem 1.5rem; background: #fff; line-height: 1.55; }
section { padding-bottom: 1.5rem; margin-bottom: 1.5rem; border-bottom: 1px solid #e3e5ee; }
img { max-width: 100%; height: auto; }
table { border-collapse: collapse; margin: 1em 0; } td { border: 1px solid #c9ccd8; padding: 4px 8px; vertical-align: top; }
";

/// A number of points as a web page writes it: at most two decimals.
fn pt(value: f64) -> String {
    let rounded = (value * 100.0).round() / 100.0;
    let mut text = format!("{rounded:.2}");
    while text.ends_with('0') {
        text.pop();
    }
    if text.ends_with('.') {
        text.pop();
    }
    if text == "-0" {
        text = "0".to_string();
    }
    text
}

/// Text as it stands between tags.
fn escaped(text: &str, into: &mut String) {
    for character in text.chars() {
        match character {
            '&' => into.push_str("&amp;"),
            '<' => into.push_str("&lt;"),
            '>' => into.push_str("&gt;"),
            '"' => into.push_str("&quot;"),
            other => into.push(other),
        }
    }
}

/// Text of a line that keeps its place: every space of it is kept, where a web page would
/// make one of several and none of one at the start.
fn escaped_keeping_spaces(text: &str, at_start: bool, into: &mut String) {
    let mut before_was_space = at_start;
    for character in text.chars() {
        if character == ' ' && before_was_space {
            into.push('\u{a0}');
        } else {
            let mut one = [0u8; 4];
            escaped(character.encode_utf8(&mut one), into);
        }
        before_was_space = character == ' ';
    }
}

/// A character as a web page can show it. Fonts of signs - the bullets of lists, ticks, arrows -
/// often give their signs numbers from a range that is set aside for private use, which no other
/// font can show; the common ones are given the sign they mean.
fn shown_character(character: char, wingdings: bool) -> char {
    let code = character as u32;
    if !(0xF020..=0xF0FF).contains(&code) {
        return character;
    }
    match (code & 0xFF, wingdings) {
        (0xB7, false) | (0x6C, true) | (0x9F, true) => '\u{2022}',
        (0xA7, _) | (0x6E, true) => '\u{25AA}',
        (0xD8, true) => '\u{27A2}',
        (0xFC, true) => '\u{2713}',
        (0xA8, true) | (0x6F, true) | (0x71, true) => '\u{25FB}',
        (0x76, true) => '\u{2756}',
        (0xE0, true) | (0xAE, false) => '\u{2192}',
        // Any other sign of such a font at least shows that something stands there.
        _ => '\u{2022}',
    }
}

/// Bytes written out in the 64 characters that go everywhere.
pub fn base64(bytes: &[u8], into: &mut String) {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    into.reserve(bytes.len().div_ceil(3) * 4);
    for group in bytes.chunks(3) {
        let held = u32::from(group[0]) << 16 | u32::from(*group.get(1).unwrap_or(&0)) << 8 | u32::from(*group.get(2).unwrap_or(&0));
        into.push(LETTERS[(held >> 18) as usize & 63] as char);
        into.push(LETTERS[(held >> 12) as usize & 63] as char);
        into.push(if group.len() > 1 { LETTERS[(held >> 6) as usize & 63] as char } else { '=' });
        into.push(if group.len() > 2 { LETTERS[held as usize & 63] as char } else { '=' });
    }
}

/// A picture of a page, ready for the web page: where it is, and its file written out as text.
struct Shown {
    left: f64,
    top: f64,
    width: f64,
    height: f64,
    address: String,
    blocks_before: usize,
}

/// Takes the pictures of one page.
struct Taker<'d> {
    /// The document as the core holds it: the same objects under the same numbers.
    document: &'d Document,
    page: (f64, f64),
    shown: Vec<Shown>,
    /// Pictures that were too large or could not be read.
    left_out: usize,
}

impl Taker<'_> {
    /// How the file packs a picture: the names of the steps, the last one first to be undone.
    fn packing(&self, number: u32, generation: i32) -> Vec<Vec<u8>> {
        let id = (number, u16::try_from(generation).unwrap_or(0));
        match self.document.get_object(id) {
            Ok(paperloom_core::lopdf::Object::Stream(stream)) => stream.filters().map(|names| names.into_iter().map(<[u8]>::to_vec).collect()).unwrap_or_default(),
            _ => Vec::new(),
        }
    }
}

impl Pictures for Taker<'_> {
    fn picture(&mut self, image: &Image<'_, '_>, placed: Affine, blocks_before: usize) {
        // A shape that is painted with a colour is not a picture of its own.
        let Image::Raster(raster) = image else { return };
        let (pixels_wide, pixels_high) = (f64::from(raster.width()), f64::from(raster.height()));
        let corners = [(0.0, 0.0), (pixels_wide, 0.0), (pixels_wide, pixels_high), (0.0, pixels_high)].map(|(x, y)| {
            let point = placed * hayro::kurbo::Point::new(x, y);
            (point.x, point.y)
        });
        let around = content::around(&corners);
        // What lies beside the page, or is too small to see, is not taken.
        if around.width() < 2.0 || around.height() < 2.0 || around.x1 <= 0.0 || around.y1 <= 0.0 || around.x0 >= self.page.0 || around.y0 >= self.page.1 {
            return;
        }
        if u64::from(raster.width()) * u64::from(raster.height()) > MOST_PIXELS {
            self.left_out += 1;
            return;
        }
        let stream = raster.stream();
        let identity = stream.obj_id();
        let packing = self.packing(identity.obj_number, identity.gen_number);
        let dict = stream.dict();
        let plain_picture = !dict.contains_key(b"SMask") && !dict.contains_key(b"Mask") && !dict.contains_key(b"Decode");
        let mut address = String::new();
        // A JPEG file that a browser can show goes into the web page as it is.
        if plain_picture && packing.len() == 1 && packing[0] == b"DCTDecode" {
            let file = stream.raw_data();
            if inspect_jpeg(&file).is_ok_and(|info| matches!(info.components, 1 | 3)) {
                address.push_str("data:image/jpeg;base64,");
                base64(&file, &mut address);
            }
        }
        if address.is_empty() {
            let mut pixels: Option<Pixels> = None;
            raster.with_rgba(|picture, alpha| pixels = Some(combined(picture, alpha)), None);
            let Some(pixels) = pixels else {
                self.left_out += 1;
                return;
            };
            let lossy = packing.iter().any(|step| step == b"DCTDecode" || step == b"JPXDecode");
            let file = if lossy && !pixels.has_alpha() { jpeg(&pixels, QUALITY, None).map(|file| ("jpeg", file)) } else { png(&pixels, None, 0, Rows::Predicted).map(|file| ("png", file)) };
            drop(pixels);
            let Ok((kind, file)) = file else {
                self.left_out += 1;
                return;
            };
            address.push_str("data:image/");
            address.push_str(kind);
            address.push_str(";base64,");
            base64(&file, &mut address);
        }
        self.shown.push(Shown { left: around.x0, top: around.y0, width: around.width(), height: around.height(), address, blocks_before });
    }
}

/// Which font every letter of a page is in, by where the letter starts.
#[derive(Default)]
struct Looks {
    /// Every look the document has, each once.
    known: Vec<Look>,
    /// The place of a letter, in quarters of a point, and the number of its look.
    at: HashMap<(i32, i32), usize>,
}

impl Looks {
    fn cell(x: f64, y: f64) -> (i32, i32) {
        ((x * 4.0).round() as i32, (y * 4.0).round() as i32)
    }

    fn find(&self, character: &Char) -> Option<usize> {
        let (x, y) = Self::cell(character.origin.x, character.origin.y);
        for (dx, dy) in [(0, 0), (-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)] {
            if let Some(found) = self.at.get(&(x + dx, y + dy)) {
                return Some(*found);
            }
        }
        None
    }
}

impl Visitor for Looks {
    fn letters(&mut self, font: &Font, letters: &[Letter]) {
        let number = match self.known.iter().position(|known| *known == font.look) {
            Some(number) => number,
            None => {
                self.known.push(font.look.clone());
                self.known.len() - 1
            }
        };
        for letter in letters {
            self.at.insert(Self::cell(letter.origin.0, letter.origin.1), number);
        }
    }
}

/// A stretch of a line in one look.
#[derive(Debug, PartialEq)]
struct Stretch {
    text: String,
    look: Option<usize>,
    size: f64,
    colour: [u8; 3],
}

/// A line as the stretches it is written in.
fn stretches(line: &Line, looks: &Looks) -> Vec<Stretch> {
    let mut found: Vec<Stretch> = Vec::new();
    let mut last_look: Option<usize> = None;
    for character in &line.chars {
        // A letter that came from the same glyph as the one before it is in the same font.
        let look = if character.made_up { last_look } else { looks.find(character).or(last_look) };
        last_look = look;
        let size = (character.size * 10.0).round() / 10.0;
        let wingdings = look.and_then(|look| looks.known.get(look)).is_some_and(|look| look.name.to_ascii_lowercase().contains("wingdings"));
        let shown = shown_character(character.character, wingdings);
        match found.last_mut() {
            Some(stretch) if shown.is_whitespace() || (stretch.look == look && stretch.size == size && stretch.colour == character.colour) => stretch.text.push(shown),
            _ => found.push(Stretch { text: shown.to_string(), look, size, colour: character.colour }),
        }
    }
    found
}

/// The size most letters of these lines have.
fn common_size<'l>(lines: impl Iterator<Item = &'l Line>) -> f64 {
    let mut counts: HashMap<i64, usize> = HashMap::new();
    for character in lines.flat_map(|line| &line.chars).filter(|character| !character.character.is_whitespace()) {
        *counts.entry((character.size * 10.0).round() as i64).or_default() += 1;
    }
    counts.into_iter().max_by_key(|(size, count)| (*count, *size)).map_or(0.0, |(size, _)| size as f64 / 10.0)
}

pub struct ToHtml {
    layout: bool,
    pictures: bool,
    files: usize,
    due: Option<Made>,
}

impl ToHtml {
    pub fn new(options: &Options) -> Outcome<Self> {
        let layout = opt_str(options, "mode", "layout", Some(&["layout", "flow"]), 20)? == "layout";
        Ok(Self { layout, pictures: opt_bool(options, "images", true), files: 0, due: None })
    }

    /// One line of a page in its place.
    fn placed_line(&self, line: &Line, looks: &Looks, into: &mut String) {
        let Some(first) = line.chars.first() else { return };
        let parts = stretches(line, looks);
        if parts.iter().all(|part| part.text.trim().is_empty()) {
            return;
        }
        let size = line.chars.iter().map(|character| character.size).fold(0.0, f64::max);
        // Where the line starts: for a level line its left end, wherever it is read from.
        let level = !line.vertical && line.direction.x > 0.98;
        let (x, y) = if level {
            (line.chars.iter().map(|character| character.origin.x.min(character.end.x)).fold(f64::INFINITY, f64::min), first.origin.y)
        } else {
            (first.origin.x, first.origin.y)
        };
        let text: String = line.chars.iter().map(|character| character.character).collect();
        into.push_str("<p");
        if text::from_the_right(&text) {
            into.push_str(" dir=\"rtl\"");
        }
        into.push_str(&format!(" style=\"left:{}pt;top:{}pt;font-size:{}pt;line-height:{}pt", pt(x), pt(y - ABOVE * size), pt(size), pt(size * 1.2)));
        // A line of several words is as wide as the PDF has it: a browser that draws the
        // letters a little narrower spreads the words, so that the line ends where it ended.
        let wide = line.chars.iter().map(|character| character.origin.x.max(character.end.x)).fold(f64::NEG_INFINITY, f64::max) - x;
        if level && wide > 0.0 && text.trim().contains(' ') {
            into.push_str(&format!(";width:{}pt", pt(wide)));
        }
        if !level {
            // A line that runs up, down or at a slant is turned about the start of its baseline.
            let angle = line.direction.y.atan2(line.direction.x).to_degrees();
            into.push_str(&format!(";transform-origin:0 {}pt;transform:rotate({}deg)", pt(ABOVE * size), pt(angle)));
        }
        into.push_str("\">");
        let mut at_start = true;
        for part in &parts {
            let mut style = String::new();
            if (part.size - (size * 10.0).round() / 10.0).abs() > 0.05 {
                style.push_str(&format!("font-size:{}pt;", pt(part.size)));
            }
            if part.colour != [0, 0, 0] {
                style.push_str(&format!("color:#{:02x}{:02x}{:02x};", part.colour[0], part.colour[1], part.colour[2]));
            }
            into.push_str("<span");
            if let Some(look) = part.look {
                into.push_str(&format!(" class=\"f{look}\""));
            }
            if !style.is_empty() {
                into.push_str(&format!(" style=\"{}\"", style.trim_end_matches(';')));
            }
            into.push('>');
            escaped_keeping_spaces(&part.text, at_start, into);
            at_start = false;
            into.push_str("</span>");
        }
        into.push_str("</p>\n");
    }

    /// A page as a sheet of its size, with everything in its place.
    fn sheet(&self, number: usize, page: &PageText, looks: &Looks, shown: &[Shown], into: &mut String) {
        into.push_str(&format!("<div id=\"page-{number}\" class=\"page\" style=\"width:{}pt;height:{}pt\">\n", pt(page.width), pt(page.height)));
        for picture in shown {
            // The picture itself is written straight into the page: put into a sentence first, a
            // photograph would stand in memory once more for as long as the sentence is copied.
            into.push_str(&format!("<img style=\"left:{}pt;top:{}pt;width:{}pt;height:{}pt\" alt=\"\" src=\"", pt(picture.left), pt(picture.top), pt(picture.width), pt(picture.height)));
            into.push_str(&picture.address);
            into.push_str("\">\n");
        }
        for line in page.blocks.iter().flat_map(|block| &block.lines) {
            self.placed_line(line, looks, into);
        }
        into.push_str("</div>\n");
    }

    /// Rows of text as what they are on a page that flows: headings, paragraphs, tables.
    fn flowing(&self, rows: &[Vec<FlowLine>], looks: &Looks, body: f64, into: &mut String) {
        let mut index = 0;
        while index < rows.len() {
            // Rows of several cells, one under the other: a table.
            let table_end = (index..rows.len()).take_while(|&row| rows[row].len() >= 2).last().map_or(index, |last| last + 1);
            if table_end - index >= 2 {
                table(&rows[index..table_end], looks, into);
                index = table_end;
                continue;
            }
            // Rows that are the same kind of thing - a heading of two lines, the lines of a
            // paragraph - go together.
            let tag = rows[index][0].tag(body);
            let strong = rows[index].len() == 1 && rows[index][0].bold;
            let mut end = index + 1;
            while end < rows.len() && rows[end].len() == 1 && rows[end - 1].len() == 1 && rows[end][0].tag(body) == tag && rows[end][0].bold == strong && (tag == "p" || end - index < 3) {
                end += 1;
            }
            let group = &rows[index..end];
            let left = group.iter().flatten().map(|line| line.left).fold(f64::INFINITY, f64::min);
            let widest = group.iter().flatten().map(|line| line.right).fold(f64::NEG_INFINITY, f64::max) - left;
            let text: String = group.iter().flatten().map(|line| line.text.as_str()).collect();
            into.push_str(&format!("<{tag}{}>", if text::from_the_right(&text) { " dir=\"rtl\"" } else { "" }));
            for (position, row) in group.iter().enumerate() {
                if position > 0 {
                    // A line that ends well before the others do was ended on purpose, and so
                    // was the line before a point of a list.
                    let before = &group[position - 1];
                    let ended_early = before.iter().map(|line| line.right).fold(f64::NEG_INFINITY, f64::max) - left < 0.85 * widest;
                    into.push_str(if tag == "p" && (ended_early || row[0].starts_a_point()) { "<br>\n" } else { " " });
                }
                for (cell, line) in row.iter().enumerate() {
                    if cell > 0 {
                        into.push('\u{2003}');
                    }
                    line.write(looks, tag == "p", into);
                }
            }
            into.push_str(&format!("</{tag}>\n"));
            index = end;
        }
    }

    /// A page as text that flows, with its pictures where they came between the text.
    fn section(&self, number: usize, page: &PageText, looks: &Looks, shown: &[Shown], into: &mut String) {
        let body = common_size(page.blocks.iter().flat_map(|block| &block.lines));
        into.push_str(&format!("<section id=\"page-{number}\">\n"));
        let picture = |picture: &Shown, into: &mut String| {
            into.push_str(&format!("<p><img style=\"width:{}pt\" alt=\"\" src=\"", pt(picture.width)));
            into.push_str(&picture.address);
            into.push_str("\"></p>\n");
        };
        let mut next = 0;
        let mut waiting: Vec<Vec<FlowLine>> = Vec::new();
        for (position, block) in page.blocks.iter().enumerate() {
            let rows = rows_of_block(block, looks);
            let picture_first = next < shown.len() && shown[next].blocks_before <= position;
            // The rows of a table, and the lines of a paragraph that are set far apart, are
            // often blocks of their own: what goes on is taken together.
            if !waiting.is_empty() && (picture_first || !goes_on(&waiting, &rows)) {
                self.flowing(&waiting, looks, body, into);
                waiting.clear();
            }
            while next < shown.len() && shown[next].blocks_before <= position {
                picture(&shown[next], into);
                next += 1;
            }
            waiting.extend(rows);
        }
        if !waiting.is_empty() {
            self.flowing(&waiting, looks, body, into);
        }
        for rest in &shown[next..] {
            picture(rest, into);
        }
        into.push_str("</section>\n");
    }
}

/// Whether the rows of a block go on with what the rows before them are: the next rows of a
/// table, or the next lines of a paragraph whose lines stand further apart than usual.
fn goes_on(before: &[Vec<FlowLine>], rows: &[Vec<FlowLine>]) -> bool {
    let (Some(last), Some(first)) = (before.last(), rows.first()) else { return false };
    let size = first[0].size.max(1.0);
    let down = first[0].baseline - last[0].baseline;
    let cells = |rows: &[Vec<FlowLine>]| rows.iter().all(|row| row.len() >= 2);
    if cells(before) && cells(rows) {
        return down > 0.0 && down < 3.5 * size;
    }
    let lines = |rows: &[Vec<FlowLine>]| rows.iter().all(|row| row.len() == 1);
    let same_edge = (last[0].left - first[0].left).abs() <= 0.5 * size;
    // The first line of a paragraph may start further in than its other lines.
    let after_indent = before.len() == 1 && first[0].left < last[0].left && last[0].left - first[0].left <= 4.0 * size;
    lines(before) && lines(rows) && down > 0.0 && down <= 2.0 * size && (last[0].size - first[0].size).abs() <= 0.05 * size && last[0].bold == first[0].bold && (same_edge || after_indent)
}

/// Rows of cells as a table. The row with the most cells says where the columns are; a cell of
/// another row goes into the column it starts or ends closest to.
fn table(rows: &[Vec<FlowLine>], looks: &Looks, into: &mut String) {
    let columns: Vec<(f64, f64)> = rows.iter().max_by_key(|row| row.len()).map(|row| row.iter().map(|cell| (cell.left, cell.right)).collect()).unwrap_or_default();
    into.push_str("<table>\n");
    for row in rows {
        let mut placed: Vec<Vec<&FlowLine>> = vec![Vec::new(); columns.len()];
        let mut least = 0;
        for cell in row {
            let apart = |column: &(f64, f64)| (cell.left - column.0).abs().min((cell.right - column.1).abs());
            let nearest = (least..columns.len()).min_by(|first, second| apart(&columns[*first]).total_cmp(&apart(&columns[*second]))).unwrap_or(columns.len().saturating_sub(1));
            placed[nearest].push(cell);
            // The cells of a row stay in their order.
            least = nearest;
        }
        into.push_str("<tr>");
        for cells in placed {
            into.push_str("<td>");
            for (position, cell) in cells.iter().enumerate() {
                if position > 0 {
                    into.push(' ');
                }
                cell.write(looks, true, into);
            }
            into.push_str("</td>");
        }
        into.push_str("</tr>\n");
    }
    into.push_str("</table>\n");
}

/// One line of a block as text that flows reads it.
struct FlowLine {
    parts: Vec<Stretch>,
    text: String,
    left: f64,
    right: f64,
    baseline: f64,
    /// The size most of its letters have.
    size: f64,
    /// Every letter of it is bold.
    bold: bool,
}

impl FlowLine {
    /// What kind of thing the line is, by the size of its letters against those of the page.
    fn tag(&self, body: f64) -> &'static str {
        if body <= 0.0 || self.text.chars().count() > 200 {
            return "p";
        }
        match self.size / body {
            ratio if ratio >= 1.8 => "h1",
            ratio if ratio >= 1.4 => "h2",
            ratio if ratio >= 1.15 => "h3",
            _ => "p",
        }
    }

    /// Whether the line starts like a point of a list: with a bullet, a dash or a number.
    fn starts_a_point(&self) -> bool {
        let text = self.text.trim_start();
        let mut letters = text.chars();
        let Some(first) = letters.next() else { return false };
        if matches!(first, '\u{2022}' | '\u{25AA}' | '\u{25E6}' | '\u{2023}' | '\u{27A2}' | '\u{2713}' | '\u{25FB}' | '\u{2756}' | '\u{2013}' | '\u{2014}' | '-' | '*') {
            return letters.next().is_none_or(char::is_whitespace);
        }
        // "1." "12)" "a)" "(3)"
        let plain = text.trim_start_matches('(');
        let marker: String = plain.chars().take_while(|character| character.is_alphanumeric()).collect();
        let after = plain[marker.len()..].chars().next();
        let numbered = !marker.is_empty() && marker.chars().count() <= 3 && (marker.chars().all(|character| character.is_ascii_digit()) || marker.chars().count() == 1);
        numbered && matches!(after, Some('.' | ')')) && plain[marker.len() + 1..].chars().next().is_none_or(char::is_whitespace)
    }

    /// Whether the line is nothing but the sign of a point of a list: a bullet, "1.", "a)".
    fn is_a_sign_alone(&self) -> bool {
        let text = self.text.trim();
        text.chars().count() <= 4 && !text.contains(char::is_whitespace) && FlowLine { parts: Vec::new(), text: format!("{text} x"), left: 0.0, right: 0.0, baseline: 0.0, size: 0.0, bold: false }.starts_a_point()
    }

    /// The line as text between tags. With `marked`, what is bold in a line that is not all
    /// bold is marked so; what is slanted is always.
    fn write(&self, looks: &Looks, marked: bool, into: &mut String) {
        let mut written = String::new();
        for part in &self.parts {
            let look = part.look.and_then(|look| looks.known.get(look));
            let bold = marked && look.is_some_and(|look| look.bold);
            let italic = look.is_some_and(|look| look.italic);
            // One space wherever the line has white space.
            let mut spaced = String::with_capacity(part.text.len());
            for character in part.text.chars() {
                if character.is_whitespace() {
                    if !spaced.ends_with(' ') {
                        spaced.push(' ');
                    }
                } else {
                    spaced.push(character);
                }
            }
            if spaced.trim().is_empty() {
                written.push_str(&spaced);
                continue;
            }
            if bold {
                written.push_str("<b>");
            }
            if italic {
                written.push_str("<i>");
            }
            escaped(&spaced, &mut written);
            if italic {
                written.push_str("</i>");
            }
            if bold {
                written.push_str("</b>");
            }
        }
        into.push_str(written.trim());
    }
}

/// The lines of a block as rows: lines that stand on one baseline are the cells of a row.
fn rows_of_block(block: &Block, looks: &Looks) -> Vec<Vec<FlowLine>> {
    let mut rows: Vec<Vec<FlowLine>> = Vec::new();
    for line in &block.lines {
        let parts = stretches(line, looks);
        let text: String = parts.iter().map(|part| part.text.as_str()).collect();
        let (Some(first), false) = (line.chars.first(), text.trim().is_empty()) else { continue };
        let ends = line.chars.iter().flat_map(|character| [character.origin.x, character.end.x]);
        let (left, right) = ends.fold((f64::INFINITY, f64::NEG_INFINITY), |(left, right), x| (left.min(x), right.max(x)));
        let letters = |bold: bool| parts.iter().filter(|part| part.look.and_then(|look| looks.known.get(look)).is_some_and(|look| look.bold) == bold).map(|part| part.text.trim().chars().count()).sum::<usize>();
        let flow = FlowLine { text, left, right, baseline: first.origin.y, size: common_size(std::iter::once(line)), bold: letters(true) > 0 && letters(false) == 0, parts };
        let level = !line.vertical && line.direction.x > 0.98;
        match rows.last_mut() {
            Some(row) if level && row.last().is_some_and(|before| (before.baseline - flow.baseline).abs() < 0.3 * flow.size.max(1.0) && flow.left > before.left) => {
                let first_cell = row.len() == 1;
                match row.last_mut() {
                    // The sign of a point of a list and what the point says are one line.
                    Some(sign) if first_cell && sign.is_a_sign_alone() => {
                        sign.parts.push(Stretch { text: " ".to_string(), look: None, size: flow.size, colour: [0; 3] });
                        sign.parts.extend(flow.parts);
                        sign.text = format!("{} {}", sign.text.trim(), flow.text);
                        sign.right = flow.right;
                        sign.size = flow.size;
                        sign.bold = flow.bold;
                    }
                    _ => row.push(flow),
                }
            }
            _ => rows.push(vec![flow]),
        }
    }
    rows
}

/// The rules that give every font of the document its look on the web page.
fn font_rules(looks: &[Look]) -> String {
    let mut rules = String::new();
    for (number, look) in looks.iter().enumerate() {
        let kind = if look.fixed {
            "monospace"
        } else if look.serif {
            "serif"
        } else {
            "sans-serif"
        };
        // A name as a style sheet takes it without trouble: letters, digits, spaces, hyphens.
        let name: String = look.name.chars().filter(|character| character.is_ascii_alphanumeric() || matches!(character, ' ' | '-')).collect();
        rules.push_str(&format!(".f{number} {{ font-family: "));
        if !name.is_empty() {
            rules.push_str(&format!("'{name}', "));
        }
        rules.push_str(kind);
        if look.bold {
            rules.push_str("; font-weight: bold");
        }
        if look.italic {
            rules.push_str("; font-style: italic");
        }
        rules.push_str("; }\n");
    }
    rules
}

/// The looks of the letters of one page: the page's instructions are gone through with the
/// transformation that takes its coordinates to the page as it is shown.
fn looks_of_page(document: &Document, page: ObjectId, to_shown: Matrix, fonts: &mut Fonts, looks: &mut Looks) {
    looks.at.clear();
    let Some(bytes) = content::page_bytes(document, page) else { return };
    content::walk(document, &Names::of_page(document, page), &bytes, State::new(to_shown), fonts, 0, looks);
}

impl Tool for ToHtml {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        let index = self.files;
        self.files += 1;
        let (mut seen, opened) = doc::open_both(cx, input, index, true)?;
        let opened = opened.ok_or_else(|| EngineError::internal("the document was not kept open"))?;
        let title = read_metadata(&opened.document)
            .into_iter()
            .find(|(label, _)| label == "Title")
            .and_then(|(_, value)| if let Value::Text(title) = value { Some(title) } else { None })
            .filter(|title| !title.trim().is_empty())
            .unwrap_or_else(|| stem(&seen.name));

        let watch = Watch::new();
        // What a reader shows on the pages: their own text, and what stands on them as a remark
        // that was typed there or in the fields of a form - the text PDF to TXT reads.
        let settings = watch.settings.clone();
        let total = seen.page_count();
        let files = cx.expected.max(index + 1) as f64;
        // Every page is written as a text of its own, and the web page is put together from them
        // at the end, in one piece of exactly its size. One text that grows page by page is moved
        // to a place of twice its size whenever it is full - and a file of photographs, which
        // stand in a web page as text, was held up to four times over that way.
        let mut sheets: Vec<String> = Vec::with_capacity(total);
        let mut looks = Looks::default();
        let mut fonts = Fonts::default();
        let mut left_out = 0;
        let mut round = Round::default();
        for number in 1..=total {
            if round.is_over() {
                seen.forget();
                round = Round::default();
            }
            let (read, shown) = {
                let page = seen.page(number - 1)?;
                let [a, b, c, d, e, f] = page.initial_transform(true).to_kurbo().as_coeffs();
                looks_of_page(&opened.document, opened.pages[number - 1], Matrix([a, b, c, d, e, f]), &mut fonts, &mut looks);
                let cache = InterpreterCache::new();
                let mut taker = Taker { document: &opened.document, page: crate::draw::shown_size(page), shown: Vec::new(), left_out: 0 };
                let read = text::read_seeing(page, &cache, &settings, if self.pictures { Some(&mut taker) } else { None });
                left_out += taker.left_out;
                (read, taker.shown)
            };
            round.read(&seen, number - 1);
            // Room for the pictures of the page is made once; what the text needs on top is little.
            let mut sheet = String::with_capacity(shown.iter().map(|picture| picture.address.len() + 256).sum::<usize>() + 1024);
            if self.layout {
                self.sheet(number, &read, &looks, &shown, &mut sheet);
            } else {
                self.section(number, &read, &looks, &shown, &mut sheet);
            }
            drop(shown);
            sheet.shrink_to_fit();
            sheets.push(sheet);
            cx.progress((index as f64 + 0.92 * number as f64 / total as f64) / files, &format!("Converting page {number} of {total}"));
        }
        drop(opened);

        let mut head = String::from("<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>");
        escaped(&title, &mut head);
        head.push_str("</title>\n<style>");
        head.push_str(if self.layout { LAYOUT_CSS } else { FLOW_CSS });
        if self.layout {
            head.push_str(&font_rules(&looks.known));
        }
        head.push_str("</style>\n</head>\n<body>\n");
        if !self.layout {
            head.push_str("<main>\n");
        }
        let foot = if self.layout { "</body>\n</html>\n" } else { "</main>\n</body>\n</html>\n" };
        let mut page = String::with_capacity(head.len() + sheets.iter().map(String::len).sum::<usize>() + foot.len());
        page.push_str(&head);
        // Each page is let go as soon as it stands in the web page.
        for sheet in sheets {
            page.push_str(&sheet);
        }
        page.push_str(foot);

        watch.tell(cx, &seen.name, "the web page");
        match left_out {
            0 => {}
            1 => cx.note(format!("A picture in “{}” is too large for a web page or could not be read. It was left out.", seen.name)),
            count => cx.note(format!("{count} pictures in “{}” are too large for a web page or could not be read. They were left out.", seen.name)),
        }
        self.due = Some(Made::new(format!("{}.html", stem(&seen.name)), HTML_MIME, page.into_bytes()).with("pages", total));
        Ok(())
    }

    fn next(&mut self, _cx: &mut Context) -> Outcome<Option<Draft>> {
        Ok(None)
    }

    fn next_file(&mut self, _cx: &mut Context) -> Outcome<Option<Made>> {
        Ok(self.due.take())
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(EngineError::invalid("Add at least one PDF file."));
        }
        Ok(vec![("files".to_string(), Value::from(self.files))])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::text::Point;

    #[test]
    fn numbers_text_and_bytes_are_written_for_a_web_page() {
        assert_eq!((pt(595.276), pt(12.0), pt(0.004), pt(-0.001)), ("595.28".to_string(), "12".to_string(), "0".to_string(), "0".to_string()));
        let mut text = String::new();
        escaped("a < b & \"c\" > d", &mut text);
        assert_eq!(text, "a &lt; b &amp; &quot;c&quot; &gt; d");
        for (bytes, wanted) in [(&b""[..], ""), (b"f", "Zg=="), (b"fo", "Zm8="), (b"foo", "Zm9v"), (b"foob", "Zm9vYg=="), (b"\xff\xfe\xfd", "//79")] {
            let mut written = String::new();
            base64(bytes, &mut written);
            assert_eq!(written, wanted);
        }
    }

    fn letter(character: char, x: f64, size: f64, colour: [u8; 3]) -> Char {
        Char { character, origin: Point { x, y: 100.0 }, end: Point { x: x + 5.0, y: 100.0 }, size, made_up: false, glyph: None, stated: false, colour }
    }

    #[test]
    fn a_line_is_cut_where_its_look_changes() {
        let mut looks = Looks::default();
        looks.known = vec![Look { name: "Plain".to_string(), ..Look::default() }, Look { name: "Strong".to_string(), bold: true, ..Look::default() }];
        looks.at.insert(Looks::cell(10.0, 100.0), 0);
        looks.at.insert(Looks::cell(15.0, 100.0), 0);
        looks.at.insert(Looks::cell(25.0, 100.0), 1);
        let black = [0; 3];
        let line = Line {
            chars: vec![letter('a', 10.0, 10.0, black), letter('b', 15.04, 10.0, black), letter(' ', 20.0, 10.0, black), letter('c', 25.0, 10.0, black), letter('d', 30.0, 10.0, [255, 0, 0]), letter('e', 35.0, 12.0, [255, 0, 0])],
            direction: Point { x: 1.0, y: 0.0 },
            vertical: false,
        };
        let found = stretches(&line, &looks);
        let summary: Vec<(&str, Option<usize>)> = found.iter().map(|stretch| (stretch.text.as_str(), stretch.look)).collect();
        // The space stays with what is before it; a letter no font was found for takes the font before it.
        assert_eq!(summary, vec![("ab ", Some(0)), ("c", Some(1)), ("d", Some(1)), ("e", Some(1))]);
        assert_eq!(common_size([line].iter()), 10.0);
    }

    fn flow_line(text: &str) -> FlowLine {
        FlowLine { parts: vec![Stretch { text: text.to_string(), look: None, size: 10.0, colour: [0; 3] }], text: text.to_string(), left: 0.0, right: 100.0, baseline: 0.0, size: 10.0, bold: false }
    }

    #[test]
    fn points_of_lists_and_headings_are_told_from_plain_lines() {
        for point in ["\u{2022} first", "- second", "1. third", "12) fourth", "(3) fifth", "a) sixth", "\u{2013} seventh"] {
            assert!(flow_line(point).starts_a_point(), "{point}");
        }
        for plain in ["A sentence that starts with a word.", "2026 was a good year", "-5 degrees", "e.g. this", "ab) no"] {
            assert!(!flow_line(plain).starts_a_point(), "{plain}");
        }
        let mut large = flow_line("Annual report");
        large.size = 20.0;
        assert_eq!((large.tag(10.0), flow_line("text").tag(10.0), large.tag(0.0)), ("h1", "p", "p"));
    }

    #[test]
    fn lines_on_one_baseline_are_the_cells_of_a_row() {
        let looks = Looks::default();
        let line = |text: &str, x: f64, y: f64| Line {
            chars: text.chars().enumerate().map(|(index, character)| Char { character, origin: Point { x: x + index as f64 * 5.0, y }, end: Point { x: x + index as f64 * 5.0 + 5.0, y }, size: 10.0, made_up: false, glyph: None, stated: false, colour: [0; 3] }).collect(),
            direction: Point { x: 1.0, y: 0.0 },
            vertical: false,
        };
        let block = Block { lines: vec![line("Item", 10.0, 100.0), line("Total", 200.0, 100.0), line("Paper", 10.0, 114.0), line("54.00", 200.0, 114.2), line("after", 10.0, 128.0)] };
        let rows = rows_of_block(&block, &looks);
        let shape: Vec<Vec<&str>> = rows.iter().map(|row| row.iter().map(|cell| cell.text.as_str()).collect()).collect();
        assert_eq!(shape, vec![vec!["Item", "Total"], vec!["Paper", "54.00"], vec!["after"]]);

        let tool = ToHtml { layout: false, pictures: false, files: 0, due: None };
        let mut written = String::new();
        tool.flowing(&rows, &looks, 10.0, &mut written);
        assert_eq!(written, "<table>\n<tr><td>Item</td><td>Total</td></tr>\n<tr><td>Paper</td><td>54.00</td></tr>\n</table>\n<p>after</p>\n");
    }

    #[test]
    fn the_sign_of_a_point_and_its_text_are_one_line_and_a_short_row_finds_its_columns() {
        let looks = Looks::default();
        let line = |text: &str, x: f64, y: f64| Line {
            chars: text.chars().enumerate().map(|(index, character)| Char { character, origin: Point { x: x + index as f64 * 5.0, y }, end: Point { x: x + index as f64 * 5.0 + 5.0, y }, size: 10.0, made_up: false, glyph: None, stated: false, colour: [0; 3] }).collect(),
            direction: Point { x: 1.0, y: 0.0 },
            vertical: false,
        };
        let list = Block { lines: vec![line("\u{2022}", 10.0, 100.0), line("First point", 30.0, 100.0), line("2.", 10.0, 114.0), line("Second", 30.0, 114.0)] };
        let rows = rows_of_block(&list, &looks);
        let texts: Vec<&str> = rows.iter().flatten().map(|cell| cell.text.as_str()).collect();
        assert_eq!(texts, vec!["\u{2022} First point", "2. Second"]);
        let tool = ToHtml { layout: false, pictures: false, files: 0, due: None };
        let mut written = String::new();
        tool.flowing(&rows, &looks, 10.0, &mut written);
        assert_eq!(written, "<p>\u{2022} First point<br>\n2. Second</p>\n");

        // A row with fewer cells: each goes under the column it lines up with.
        let sums = Block { lines: vec![line("Item", 10.0, 100.0), line("Count", 100.0, 100.0), line("Total", 200.0, 100.0), line("Sum", 10.0, 114.0), line("54.00", 200.0, 114.0)] };
        let mut written = String::new();
        table(&rows_of_block(&sums, &looks), &looks, &mut written);
        assert_eq!(written, "<table>\n<tr><td>Item</td><td>Count</td><td>Total</td></tr>\n<tr><td>Sum</td><td></td><td>54.00</td></tr>\n</table>\n");
    }

    #[test]
    fn spaces_that_a_web_page_would_drop_are_kept_and_signs_are_shown() {
        let mut text = String::new();
        escaped_keeping_spaces("  a  b <c", true, &mut text);
        assert_eq!(text, "\u{a0}\u{a0}a \u{a0}b &lt;c");
        assert_eq!((shown_character('\u{F0B7}', false), shown_character('\u{F0FC}', true), shown_character('x', true)), ('\u{2022}', '\u{2713}', 'x'));
    }

    #[test]
    fn fonts_become_rules_of_the_style_sheet() {
        let rules = font_rules(&[
            Look { name: "Times New Roman".to_string(), serif: true, italic: true, ..Look::default() },
            Look { name: "Odd';}Name".to_string(), bold: true, fixed: true, ..Look::default() },
            Look::default(),
        ]);
        assert_eq!(rules, ".f0 { font-family: 'Times New Roman', serif; font-style: italic; }\n.f1 { font-family: 'OddName', monospace; font-weight: bold; }\n.f2 { font-family: sans-serif; }\n");
    }
}
