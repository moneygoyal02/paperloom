//! The text of a page: its characters with their places, gathered into lines and blocks.
//!
//! A PDF does not hold lines or words. It holds glyphs, each put at a place of its own, in the
//! order the program that wrote the file found convenient. What is a word, a line or a paragraph
//! has to be concluded from where the glyphs are:
//!
//! - a glyph that follows the one before it on the same baseline belongs to the same line; when
//!   the gap between them is wider than a part of a letter, there is a space between them, even
//!   if the file has none (many files move the pen instead of drawing a space);
//! - a glyph that starts further down belongs to a new line, and a new block when it is far away;
//! - text is read in the order of the file, or, for "reading order", block by block from the top.
//!
//! Places are in points, in the page as it is shown: after its rotation, from the top left corner.

use hayro::hayro_interpret::font::{Glyph, GlyphRun};
use hayro::hayro_interpret::hayro_cmap::{BfString, WritingMode};
use hayro::hayro_interpret::util::TransformExt;
use hayro::hayro_interpret::{
    interpret_page, BlendMode, ClipPath, Context as Interpreter, Device, DrawMode, DrawProps, Image, ImageDrawProps, InterpreterCache, InterpreterSettings, Paint, SoftMask,
};
use hayro::hayro_syntax::page::Page;
use hayro::kurbo::{Affine, BezPath, Shape};

use crate::draw::shown_size;

/// A gap of less than this part of the letter height between two glyphs is no gap.
const NO_GAP: f64 = 0.15;
/// A gap of up to this much is a space between two words of one line; a wider one ends the line.
const WIDEST_SPACE: f64 = 0.8;
/// A glyph that starts this far or less above or below the baseline is still on the line.
const OFF_BASELINE: f64 = 0.8;
/// A new line that starts this far or less from the last one belongs to the same block.
const NEXT_LINE: f64 = 1.5;
/// The same character drawn again this close to itself is one character printed bold.
const SAME_PLACE: f64 = 0.1;
/// How far a letter reaches above and below its baseline, as parts of its height: what fonts
/// commonly say about themselves.
const ASCENT: f64 = 0.95;
const DESCENT: f64 = 0.25;
/// How high the body of a letter is, as a part of its height: an "x" in most fonts.
const BODY: f64 = 0.5;
/// A line that leans more than this (the cosine of about 11 degrees) is not split into words
/// for reading the page row by row: it is read as one piece.
const LEVEL: f64 = 0.98;
/// Words whose tops or bottoms are this close, in points, stand on one row of the page.
const SAME_ROW: f64 = 3.0;
/// A gap between two rows is shown by this many empty lines at most.
const MOST_EMPTY_LINES: i64 = 5;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    fn along(self, direction: Point, distance: f64) -> Point {
        Point { x: self.x + direction.x * distance, y: self.y + direction.y * distance }
    }

    /// Of this point and `start`, the one that lies further back along `direction`.
    fn min_along(self, start: Point, direction: Point) -> Point {
        if (self.x - start.x) * direction.x + (self.y - start.y) * direction.y <= 0.0 {
            self
        } else {
            start
        }
    }
}

/// The smallest upright rectangle around something.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

impl Bounds {
    fn of(points: &[Point]) -> Bounds {
        let mut bounds = Bounds { x0: f64::INFINITY, y0: f64::INFINITY, x1: f64::NEG_INFINITY, y1: f64::NEG_INFINITY };
        for point in points {
            bounds.x0 = bounds.x0.min(point.x);
            bounds.y0 = bounds.y0.min(point.y);
            bounds.x1 = bounds.x1.max(point.x);
            bounds.y1 = bounds.y1.max(point.y);
        }
        bounds
    }

    fn with(self, other: Bounds) -> Bounds {
        Bounds { x0: self.x0.min(other.x0), y0: self.y0.min(other.y0), x1: self.x1.max(other.x1), y1: self.y1.max(other.y1) }
    }

    /// What both have in common; possibly nothing, which `is_empty` tells.
    fn common(self, other: Bounds) -> Bounds {
        Bounds { x0: self.x0.max(other.x0), y0: self.y0.max(other.y0), x1: self.x1.min(other.x1), y1: self.y1.min(other.y1) }
    }

    pub fn width(self) -> f64 {
        self.x1 - self.x0
    }

    pub fn height(self) -> f64 {
        self.y1 - self.y0
    }
}

#[derive(Clone, Debug)]
pub struct Char {
    pub character: char,
    /// Where the glyph starts on its baseline.
    pub origin: Point,
    /// Where the next glyph would start.
    pub end: Point,
    /// The height of the letters.
    pub size: f64,
    /// A space the page does not draw, put where the pen was moved instead.
    pub made_up: bool,
    /// Where what it was read from starts and ends, for a character that shares it with
    /// others: the three letters of the one shape that stands for "ffi", or the letters of a
    /// text the file gives for a stretch of several glyphs.
    pub glyph: Option<(Point, Point)>,
    /// The file says what this character is, in place of what its glyph says.
    pub stated: bool,
    /// The colour it is drawn in: red, green, blue.
    pub colour: [u8; 3],
}

impl Char {
    /// Where what this character was read from starts and ends: the whole of it, also where
    /// the character is only one of several it stands for.
    pub fn whole(&self) -> (Point, Point) {
        self.glyph.unwrap_or((self.origin, self.end))
    }
}

#[derive(Clone, Debug)]
pub struct Line {
    pub chars: Vec<Char>,
    /// The direction of the baseline, of length 1.
    pub direction: Point,
    /// Written from top to bottom.
    pub vertical: bool,
}

impl Line {
    pub fn text(&self) -> String {
        self.chars.iter().map(|character| character.character).collect()
    }

    /// The corners of a character: on the left above and below, on the right above and below.
    pub fn corners(&self, character: &Char) -> [Point; 4] {
        // Across the baseline, towards the top of the letters. On an upright page that is up.
        let up = Point { x: self.direction.y, y: -self.direction.x };
        let (above, below) = (ASCENT * character.size, -DESCENT * character.size);
        [character.origin.along(up, above), character.origin.along(up, below), character.end.along(up, above), character.end.along(up, below)]
    }

    pub fn bounds(&self) -> Bounds {
        let mut bounds: Option<Bounds> = None;
        for character in &self.chars {
            let around = Bounds::of(&self.corners(character));
            bounds = Some(bounds.map_or(around, |so_far| so_far.with(around)));
        }
        bounds.unwrap_or(Bounds { x0: 0.0, y0: 0.0, x1: 0.0, y1: 0.0 })
    }
}

#[derive(Clone, Debug, Default)]
pub struct Block {
    pub lines: Vec<Line>,
}

impl Block {
    pub fn bounds(&self) -> Bounds {
        let mut lines = self.lines.iter().map(Line::bounds);
        let first = lines.next().unwrap_or(Bounds { x0: 0.0, y0: 0.0, x1: 0.0, y1: 0.0 });
        lines.fold(first, Bounds::with)
    }
}

/// The text of one page.
#[derive(Clone, Debug, Default)]
pub struct PageText {
    pub blocks: Vec<Block>,
    pub width: f64,
    pub height: f64,
    /// Characters the file does not say the meaning of.
    pub unknown: usize,
}

impl PageText {
    /// True when the page has anything but white space.
    pub fn has_text(&self) -> bool {
        self.blocks.iter().flat_map(|block| &block.lines).flat_map(|line| &line.chars).any(|character| !character.character.is_whitespace())
    }

    /// The text line by line, in the order the file has it.
    pub fn as_stored(&self) -> String {
        let mut text = String::new();
        for line in self.blocks.iter().flat_map(|block| &block.lines) {
            text.extend(line.chars.iter().map(|character| character.character));
            text.push('\n');
        }
        text
    }

    /// The words of the page with the rectangles around them, in the order the file has them.
    pub fn words(&self) -> Vec<Word> {
        let mut words = Vec::new();
        for line in self.blocks.iter().flat_map(|block| &block.lines) {
            line_words(line, 0.0, &mut words);
        }
        words
    }

    /// The text as it stands on the page: row by row from the top, every row from its start to
    /// its end, with spaces where the page has gaps and empty lines where it has room between
    /// rows. Two columns next to each other come out next to each other.
    ///
    /// Text that runs up, down or at a slant is read the same way, as it stands when the page
    /// is turned so that it is level; it follows the level text.
    pub fn as_read(&self) -> String {
        // The lines of the page by the direction they run in, in whole degrees; level lines first.
        let mut groups: Vec<(i32, Vec<Word>)> = vec![(0, Vec::new())];
        for line in self.blocks.iter().flat_map(|block| &block.lines) {
            let turned = if !line.vertical && line.direction.x >= LEVEL { 0 } else { line.direction.y.atan2(line.direction.x).to_degrees().round() as i32 };
            let position = match groups.iter().position(|(angle, _)| *angle == turned) {
                Some(position) => position,
                None => {
                    groups.push((turned, Vec::new()));
                    groups.len() - 1
                }
            };
            line_words(line, f64::from(turned), &mut groups[position].1);
        }
        let parts: Vec<String> = groups.into_iter().map(|(_, words)| in_rows(words)).filter(|part| !part.is_empty()).collect();
        parts.join("\n\n")
    }

    /// The words of the page row by row, as the page is read: the rows of level text from the
    /// top, every row from its start to its end; then, line by line, text that runs up, down
    /// or at a slant. The rectangles are those of the page as it is shown.
    pub fn rows(&self) -> Vec<Vec<Word>> {
        let mut level: Vec<Word> = Vec::new();
        let mut turned: Vec<Vec<Word>> = Vec::new();
        for line in self.blocks.iter().flat_map(|block| &block.lines) {
            if !line.vertical && line.direction.x >= LEVEL {
                line_words(line, 0.0, &mut level);
            } else {
                let mut words = Vec::new();
                line_words(line, 0.0, &mut words);
                turned.push(words);
            }
        }
        let mut rows: Vec<Vec<Word>> = Vec::new();
        for (_, mut row) in rows_of(level) {
            let (order, _) = row_as_read(&mut row);
            let mut places: Vec<Option<Word>> = row.into_iter().map(Some).collect();
            rows.push(order.into_iter().filter_map(|index| places[index].take()).collect());
        }
        rows.extend(turned);
        rows.retain(|row| !row.is_empty());
        rows
    }

    /// The text as plain lines: in the order of the file, or as it stands on the page.
    pub fn plain(&self, reading_order: bool) -> String {
        if reading_order {
            self.as_read()
        } else {
            self.as_stored()
        }
    }
}

/// The words of a line, with their rectangles as they are when the page is turned back by
/// `degrees` (so that a line running in that direction is level).
fn line_words(line: &Line, degrees: f64, words: &mut Vec<Word>) {
    let (sine, cosine) = degrees.to_radians().sin_cos();
    let turned = |point: Point| if degrees == 0.0 { point } else { Point { x: point.x * cosine + point.y * sine, y: -point.x * sine + point.y * cosine } };
    let mut current: Option<Word> = None;
    for character in &line.chars {
        // What separates words: a space, a tab, a space that does not break.
        if character.character <= ' ' || character.character == '\u{a0}' {
            words.extend(current.take());
            continue;
        }
        let around = Bounds::of(&line.corners(character).map(turned));
        match &mut current {
            Some(word) => {
                word.text.push(character.character);
                word.bounds = word.bounds.with(around);
            }
            None => current = Some(Word { text: character.character.to_string(), bounds: around }),
        }
    }
    words.extend(current);
}

/// How many rows would fit between a row and the one above it; less than none when the two lie
/// over each other by more than half.
fn room(bounds: &Bounds, above: &Bounds) -> i64 {
    if bounds.height() > 0.0 {
        ((bounds.y0 - above.y1) / bounds.height()).round_ties_even() as i64
    } else {
        0
    }
}

/// Words as the rows they stand in, from the top. The words of a row are in no order yet.
fn rows_of(mut words: Vec<Word>) -> Vec<(Bounds, Vec<Word>)> {
    // From the top; words that end at one height from the left.
    words.sort_by(|first, second| first.bounds.y1.total_cmp(&second.bounds.y1).then(first.bounds.x0.total_cmp(&second.bounds.x0)));

    // A word stands on the row before it when their tops or their bottoms agree.
    let mut rows: Vec<(Bounds, Vec<Word>)> = Vec::new();
    for word in words {
        match rows.last_mut() {
            Some((bounds, row)) if (bounds.y0 - word.bounds.y0).abs() <= SAME_ROW || (bounds.y1 - word.bounds.y1).abs() <= SAME_ROW => {
                *bounds = bounds.with(word.bounds);
                row.push(word);
            }
            _ => rows.push((word.bounds, vec![word])),
        }
    }
    rows.sort_by(|(first, _), (second, _)| first.y1.total_cmp(&second.y1));

    // Rows that lie over each other are one row: the lines of two columns that are set a
    // little apart, a word that is raised or lowered.
    let mut joined: Vec<(Bounds, Vec<Word>)> = Vec::with_capacity(rows.len());
    for (bounds, row) in rows {
        match joined.last_mut() {
            Some((above, words)) if room(&bounds, above) < 0 => {
                *above = above.with(bounds);
                words.extend(row);
            }
            _ => joined.push((bounds, row)),
        }
    }
    joined
}

/// The words of a row in the order they are read: from the left, or - for a row of Hebrew or
/// Arabic - from its right end. The second answer says which.
fn row_as_read(row: &mut [Word]) -> (Vec<usize>, bool) {
    row.sort_by(|first, second| first.bounds.x0.total_cmp(&second.bounds.x0));
    let ways: Vec<Way> = row.iter().map(|word| word_way(&word.text)).collect();
    let from_right = reads_from_right(&ways);
    (reading_order(&ways, from_right), from_right)
}

/// Words as rows of text: from the top, every row from its start to its end, gaps as spaces
/// and room between rows as empty lines.
fn in_rows(words: Vec<Word>) -> String {
    if words.is_empty() {
        return String::new();
    }
    let left = words.iter().map(|word| word.bounds.x0).fold(f64::INFINITY, f64::min);
    let joined = rows_of(words);

    let mut text = String::new();
    let mut above: Option<Bounds> = None;
    for (bounds, mut row) in joined {
        if let Some(above) = above {
            // Room between two rows becomes empty lines, as many as rows would fit in.
            for _ in 0..=room(&bounds, &above).clamp(0, MOST_EMPTY_LINES) {
                text.push('\n');
            }
        }
        above = Some(bounds);

        let (order, from_right) = row_as_read(&mut row);
        let mut before: Option<Bounds> = None;
        for index in order {
            let word = &row[index];
            let letters = word.text.chars().count() as f64;
            // A gap is as many spaces as letters of the word after it would fit in.
            let gap = match before {
                Some(before) => (word.bounds.x0 - before.x1).max(before.x0 - word.bounds.x1),
                None if from_right => 0.0,
                None => word.bounds.x0 - left,
            };
            let fitting = if word.bounds.width() > 0.0 { (gap / word.bounds.width() * letters).round_ties_even().max(0.0) as usize } else { 0 };
            // Two words are never run together, however close they stand.
            let spaces = if before.is_some() { fitting.max(1) } else { fitting };
            text.extend(std::iter::repeat_n(' ', spaces));
            text.push_str(&word.text);
            before = Some(word.bounds);
        }
    }
    text
}

/// A word with the rectangle around it.
#[derive(Clone, Debug)]
pub struct Word {
    pub text: String,
    pub bounds: Bounds,
}

// --------------------------------------------------------------------------- right to left

/// Which way a character is read.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Way {
    /// From the left: the letters of most scripts.
    Left,
    /// From the right: Hebrew, Arabic and their relatives.
    Right,
    /// A digit: read from the left wherever it stands.
    Number,
    /// Either: spaces and punctuation go the way of what is around them.
    Either,
}

fn way(character: char) -> Way {
    match character as u32 {
        0x30..=0x39 | 0x0660..=0x0669 | 0x06F0..=0x06F9 => Way::Number,
        0x0590..=0x08FF | 0xFB1D..=0xFDFF | 0xFE70..=0xFEFF | 0x10800..=0x10FFF | 0x1E800..=0x1EFFF => Way::Right,
        _ if character.is_alphabetic() => Way::Left,
        _ => Way::Either,
    }
}

/// The way of a word: that of its first letter, or of its digits when it has no letter.
fn word_way(word: &str) -> Way {
    let mut found = Way::Either;
    for character in word.chars() {
        match way(character) {
            strong @ (Way::Left | Way::Right) => return strong,
            Way::Number => found = Way::Number,
            Way::Either => {}
        }
    }
    found
}

/// Whether a text is read from the right: when more of its letters are than not.
pub fn from_the_right(text: &str) -> bool {
    let ways: Vec<Way> = text.chars().map(way).collect();
    reads_from_right(&ways)
}

/// Whether a line is one of a text that runs from the right: when more of it does than not.
fn reads_from_right(ways: &[Way]) -> bool {
    let right = ways.iter().filter(|way| **way == Way::Right).count();
    right > 0 && right >= ways.iter().filter(|way| **way == Way::Left).count()
}

/// The order in which things that stand from left to right on the page are read, when some of
/// them are read from the right. `from_right` says which way the line as a whole runs.
///
/// A page shows Hebrew and Arabic from right to left and everything else from left to right,
/// each stretch in its own direction. Reading order is found the way the Unicode standard
/// arranges such lines for display, applied the other way round: every stretch gets a level -
/// the deeper, the more often it is turned - and from the deepest level up, each stretch of
/// that level or deeper is turned around.
fn reading_order(ways: &[Way], from_right: bool) -> Vec<usize> {
    let count = ways.len();
    let mut order: Vec<usize> = (0..count).collect();
    if !ways.contains(&Way::Right) {
        return order;
    }
    // Digits next to letters read from the left are part of them; other digits stand in text
    // that runs from the right and keep their own order there.
    let mut resolved: Vec<Way> = ways.to_vec();
    let mut strong = if from_right { Way::Right } else { Way::Left };
    for way in resolved.iter_mut() {
        match *way {
            Way::Left | Way::Right => strong = *way,
            Way::Number if strong == Way::Left => *way = Way::Left,
            _ => {}
        }
    }
    // Spaces and punctuation between two stretches of one way go that way, any other the way
    // of the line. For this, digits count as text from the right.
    let side = |way: Way| if way == Way::Left { Way::Left } else { Way::Right };
    let base = if from_right { Way::Right } else { Way::Left };
    let mut index = 0;
    while index < count {
        if resolved[index] != Way::Either {
            index += 1;
            continue;
        }
        let start = index;
        while index < count && resolved[index] == Way::Either {
            index += 1;
        }
        let before = if start == 0 { base } else { side(resolved[start - 1]) };
        let after = if index == count { base } else { side(resolved[index]) };
        let filled = if before == after { before } else { base };
        for way in &mut resolved[start..index] {
            *way = filled;
        }
    }
    let base_level = u8::from(from_right);
    let levels: Vec<u8> = resolved
        .iter()
        .map(|way| match way {
            Way::Right => 1,
            Way::Number => 2,
            _ => {
                if from_right {
                    2
                } else {
                    0
                }
            }
        })
        .collect();
    let deepest = levels.iter().copied().max().unwrap_or(base_level);
    for level in (1..=deepest).rev() {
        let mut index = 0;
        while index < count {
            if levels[order[index]] < level {
                index += 1;
                continue;
            }
            let start = index;
            while index < count && levels[order[index]] >= level {
                index += 1;
            }
            order[start..index].reverse();
        }
    }
    order
}

/// The lines of a page with their places, for looking at what was read (the command-line
/// program's question `page-text`).
pub fn describe(page: &PageText) -> paperloom_core::Value {
    use paperloom_core::Value;
    let number = |value: f64| Value::Float((value * 100.0).round() / 100.0);
    let frame = |bounds: Bounds| Value::List(vec![number(bounds.x0), number(bounds.y0), number(bounds.x1), number(bounds.y1)]);
    let blocks = page
        .blocks
        .iter()
        .map(|block| {
            let lines = block
                .lines
                .iter()
                .map(|line| {
                    Value::Map(vec![
                        ("text".to_string(), Value::from(line.text())),
                        ("box".to_string(), frame(line.bounds())),
                        ("direction".to_string(), Value::List(vec![number(line.direction.x), number(line.direction.y)])),
                        ("origin".to_string(), line.chars.first().map_or(Value::Null, |first| Value::List(vec![number(first.origin.x), number(first.origin.y)]))),
                        ("size".to_string(), line.chars.first().map_or(Value::Null, |first| number(first.size))),
                    ])
                })
                .collect();
            Value::Map(vec![("box".to_string(), frame(block.bounds())), ("lines".to_string(), Value::List(lines))])
        })
        .collect();
    Value::Map(vec![("width".to_string(), number(page.width)), ("height".to_string(), number(page.height)), ("blocks".to_string(), Value::List(blocks))])
}

/// The letters a glyph that joins several of them stands for. Text that is read or searched
/// should hold what was typed, not the shape it was printed with.
fn ligature(character: char) -> Option<&'static str> {
    Some(match character {
        '\u{FB00}' => "ff",
        '\u{FB01}' => "fi",
        '\u{FB02}' => "fl",
        '\u{FB03}' => "ffi",
        '\u{FB04}' => "ffl",
        '\u{FB05}' | '\u{FB06}' => "st",
        _ => return None,
    })
}

/// Whether a space may be put after this character where the pen was moved: between letters of
/// the scripts that separate words by spaces, not between the characters of Chinese or Japanese.
fn takes_space(character: char) -> bool {
    let code = character as u32;
    character != ' ' && (code < 0x0700 || (0x2000..=0x20CF).contains(&code))
}

/// A glyph as the renderer hands it over, in the page as it is shown.
struct Placed {
    origin: Point,
    /// What one unit of the glyph's own width and height is on the page. The first may be
    /// stretched for a font that is not in the file (see `width_unit`).
    across: Point,
    upward: Point,
    /// The width the file gives the glyph, in the glyph's units.
    advance: Option<f64>,
    text: Option<BfString>,
}

fn length(point: Point) -> f64 {
    point.x.hypot(point.y)
}

/// How long one unit of glyph width is on the page, for the glyphs of one run.
///
/// The renderer gives every glyph a transform, and for a font that is in the file the transform
/// says it exactly. For a font that is not in the file the renderer draws a similar font and
/// stretches each of its glyphs to the width the file expects, and that stretch is part of the
/// transform. Most glyphs of such a font need none, so the value most glyphs agree on is taken;
/// where they do not agree, the text is taken to be as wide as it is high.
fn width_unit(glyphs: &[Placed]) -> f64 {
    let mut lengths: Vec<f64> = glyphs.iter().map(|glyph| length(glyph.across)).filter(|length| *length > 0.0).collect();
    if lengths.is_empty() {
        return glyphs.first().map_or(0.0, |glyph| length(glyph.upward));
    }
    lengths.sort_by(f64::total_cmp);
    let same = |first: f64, second: f64| (first - second).abs() <= first.abs().max(second.abs()) * 1e-4;
    if same(lengths[0], lengths[lengths.len() - 1]) {
        return lengths[0];
    }
    let (mut best, mut most) = (lengths[0], 0);
    let mut start = 0;
    while start < lengths.len() {
        let mut end = start + 1;
        while end < lengths.len() && same(lengths[start], lengths[end]) {
            end += 1;
        }
        if end - start > most {
            most = end - start;
            best = lengths[start];
        }
        start = end;
    }
    if most * 2 >= lengths.len() {
        best
    } else {
        glyphs.first().map_or(best, |glyph| length(glyph.upward))
    }
}

/// The line that is being written.
struct Pen {
    /// Where the next glyph would start.
    at: Point,
    /// Where the last glyph started.
    last_origin: Point,
    last: char,
    direction: Point,
    vertical: bool,
}

/// The text a file gives for a stretch of glyphs, in place of what the glyphs say themselves:
/// a ligature, a syllable of an Indian script, a letter drawn from several pieces.
struct Stated {
    text: String,
    /// The text has been put where the first glyph of the stretch is.
    placed: bool,
    /// The characters it became: their block, line and place in the line.
    chars: Vec<(usize, usize, usize)>,
    /// Where the first glyph of the stretch starts, the direction it runs in and its height.
    start: Option<(Point, Point, f64)>,
}

/// A text string of a PDF as text: UTF-16 or UTF-8 when it starts with their mark, otherwise
/// in the encoding of the PDF standard, which is Latin-1 for all but a few characters.
pub(crate) fn text_string(bytes: &[u8]) -> String {
    match bytes {
        [0xFE, 0xFF, rest @ ..] => char::decode_utf16(rest.chunks_exact(2).map(|pair| u16::from_be_bytes([pair[0], pair[1]]))).map(|unit| unit.unwrap_or('\u{FFFD}')).collect(),
        [0xFF, 0xFE, rest @ ..] => char::decode_utf16(rest.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]]))).map(|unit| unit.unwrap_or('\u{FFFD}')).collect(),
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        _ => bytes
            .iter()
            .map(|&byte| match byte {
                0x80 => '\u{2022}',
                0x81 => '\u{2020}',
                0x82 => '\u{2021}',
                0x83 => '\u{2026}',
                0x84 => '\u{2014}',
                0x85 => '\u{2013}',
                0x86 => '\u{192}',
                0x87 => '\u{2044}',
                0x88 => '\u{2039}',
                0x89 => '\u{203A}',
                0x8A => '\u{2212}',
                0x8B => '\u{2030}',
                0x8C => '\u{201E}',
                0x8D => '\u{201C}',
                0x8E => '\u{201D}',
                0x8F => '\u{2018}',
                0x90 => '\u{2019}',
                0x91 => '\u{201A}',
                0x92 => '\u{2122}',
                0x93 => '\u{FB01}',
                0x94 => '\u{FB02}',
                0x95 => '\u{141}',
                0x96 => '\u{152}',
                0x97 => '\u{160}',
                0x98 => '\u{178}',
                0x99 => '\u{17D}',
                0x9A => '\u{131}',
                0x9B => '\u{142}',
                0x9C => '\u{153}',
                0x9D => '\u{161}',
                0x9E => '\u{17E}',
                0xA0 => '\u{20AC}',
                other => char::from(other),
            })
            .collect(),
    }
}

/// Takes the pictures of a page while its text is read.
pub trait Pictures {
    /// A picture the page draws: where it is put - the transformation takes its pixels, counted
    /// from its top left corner, to their places on the page as it is shown - and how many
    /// blocks of text came before it.
    fn picture(&mut self, image: &Image<'_, '_>, placed: Affine, blocks_before: usize);
}

/// Puts the characters of a page into lines and blocks as they come.
struct Gatherer<'s> {
    page: PageText,
    pen: Option<Pen>,
    /// One entry for every marked stretch of the file that is open; it holds the text the
    /// file gives for the stretch, if it gives one.
    stated: Vec<Option<Stated>>,
    /// What of the page can be seen where the file is being read: the page itself, and inside
    /// it the rectangle around every area the file limits its drawing to.
    seen: Vec<Bounds>,
    /// The colour of the glyphs that are being read.
    ink: [u8; 3],
    /// Who takes the pictures of the page, if anyone does.
    pictures: Option<&'s mut dyn Pictures>,
    /// While a text the file states is put down: where its characters went.
    stating: Option<Vec<(usize, usize, usize)>>,
}

impl<'s> Gatherer<'s> {
    fn new(width: f64, height: f64) -> Self {
        Self {
            page: PageText { blocks: Vec::new(), width, height, unknown: 0 },
            pen: None,
            stated: Vec::new(),
            seen: vec![Bounds { x0: 0.0, y0: 0.0, x1: width, y1: height }],
            ink: [0; 3],
            pictures: None,
            stating: None,
        }
    }

    fn limit(&mut self, area: Bounds) {
        let so_far = self.seen.last().copied().unwrap_or(area);
        self.seen.push(so_far.common(area));
    }

    #[cfg(test)]
    fn put(&mut self, character: char, origin: Point, direction: Point, advance: f64, size: f64, vertical: bool) {
        self.put_part(character, origin, direction, advance, size, vertical, None);
    }

    /// Put a character that is one of several its glyph stands for; `glyph` is where the whole
    /// glyph starts and ends.
    #[allow(clippy::too_many_arguments)]
    fn put_part(&mut self, character: char, origin: Point, direction: Point, advance: f64, size: f64, vertical: bool, glyph: Option<(Point, Point)>) {
        let end = origin.along(direction, advance);
        let size = if size > 0.0 { size } else { 1.0 };
        // Text that cannot be seen - beside the page, or outside the area the file limits its
        // drawing to - is not text of the page. What counts is the body of the letter, from its
        // baseline to the height of a small letter: a letter of which only a tip shows is not read.
        let up = Point { x: direction.y, y: -direction.x };
        let body = Bounds::of(&[origin, end, origin.along(up, BODY * size), end.along(up, BODY * size)]);
        let touches = |seen: &Bounds| seen.x0 <= body.x1 && body.x0 <= seen.x1 && seen.y0 <= body.y1 && body.y0 <= seen.y1 && seen.x0 < seen.x1 && seen.y0 < seen.y1;
        if !self.seen.last().is_some_and(touches) {
            return;
        }

        enum Step {
            Same { space: bool },
            NewLine,
            NewBlock,
        }
        let step = match &self.pen {
            None => Step::NewBlock,
            Some(pen) => {
                let same_way = pen.vertical == vertical && pen.direction.x * direction.x + pen.direction.y * direction.y > 0.9998;
                let (dx, dy) = (origin.x - pen.at.x, origin.y - pen.at.y);
                let along = (dx * pen.direction.x + dy * pen.direction.y) / size;
                let across = (-dx * pen.direction.y + dy * pen.direction.x) / size;
                if same_way && character == pen.last && length(Point { x: origin.x - pen.last_origin.x, y: origin.y - pen.last_origin.y }) / size < SAME_PLACE {
                    // Printed twice in one place to look bold: one character.
                    return;
                }
                if !same_way {
                    Step::NewBlock
                } else if across.abs() < OFF_BASELINE {
                    if along.abs() < NO_GAP {
                        Step::Same { space: false }
                    } else if along.abs() < WIDEST_SPACE {
                        Step::Same { space: !vertical && takes_space(pen.last) && character != ' ' }
                    } else {
                        Step::NewLine
                    }
                } else if across.abs() <= NEXT_LINE {
                    Step::NewLine
                } else {
                    Step::NewBlock
                }
            }
        };

        match step {
            Step::Same { space } => {
                if space {
                    if let (Some(pen), Some(line)) = (&self.pen, self.page.blocks.last_mut().and_then(|block| block.lines.last_mut())) {
                        line.chars.push(Char { character: ' ', origin: pen.at, end: origin, size, made_up: true, glyph: None, stated: false, colour: self.ink });
                    }
                }
            }
            Step::NewLine => {
                if let Some(block) = self.page.blocks.last_mut() {
                    block.lines.push(Line { chars: Vec::new(), direction, vertical });
                }
            }
            Step::NewBlock => self.page.blocks.push(Block { lines: vec![Line { chars: Vec::new(), direction, vertical }] }),
        }
        let block = self.page.blocks.len().saturating_sub(1);
        if let Some((line_index, line)) = self.page.blocks.last_mut().and_then(|block| block.lines.iter_mut().enumerate().last()) {
            line.chars.push(Char { character, origin, end, size, made_up: false, glyph, stated: self.stating.is_some(), colour: self.ink });
            if let Some(placed) = &mut self.stating {
                placed.push((block, line_index, line.chars.len() - 1));
            }
        }
        // The line keeps the direction it started with; the pen follows the glyphs.
        let line_direction = self.pen.as_ref().filter(|_| matches!(step, Step::Same { .. })).map_or(direction, |pen| pen.direction);
        self.pen = Some(Pen { at: end, last_origin: origin, last: character, direction: line_direction, vertical });
    }
}

impl<'a> Device<'a> for Gatherer<'_> {
    fn draw_path(&mut self, _: &BezPath, _: DrawProps<'a>, _: &DrawMode) {}
    fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'a>>, _: BlendMode) {}
    fn pop_transparency_group(&mut self) {}

    fn draw_image(&mut self, image: Image<'a, '_>, props: ImageDrawProps<'a>) {
        let blocks = self.page.blocks.len();
        if let Some(pictures) = &mut self.pictures {
            pictures.picture(&image, props.transform, blocks);
        }
    }

    fn push_clip_path(&mut self, clip: &ClipPath) {
        let around = clip.path.bounding_box();
        self.limit(Bounds { x0: around.x0, y0: around.y0, x1: around.x1, y1: around.y1 });
    }

    fn push_clip_rect(&mut self, rect: &hayro::kurbo::Rect) {
        self.limit(Bounds { x0: rect.x0.min(rect.x1), y0: rect.y0.min(rect.y1), x1: rect.x0.max(rect.x1), y1: rect.y0.max(rect.y1) });
    }

    fn pop_clip(&mut self) {
        if self.seen.len() > 1 {
            self.seen.pop();
        }
    }

    fn begin_marked_content(&mut self, _tag: &[u8], properties: Option<&hayro::hayro_syntax::object::Dict<'_>>) {
        let text = properties.and_then(|properties| properties.get::<hayro::hayro_syntax::object::String<'_>>(b"ActualText"));
        self.stated.push(text.map(|text| Stated { text: text_string(text.as_bytes()), placed: false, chars: Vec::new(), start: None }));
    }

    fn end_marked_content(&mut self) {
        self.stated.pop();
    }

    fn draw_glyph_run(&mut self, run: &GlyphRun<'_, 'a>, props: DrawProps<'a>, _: &DrawMode) {
        let vertical = run.writing_mode() == WritingMode::Vertical;
        self.ink = match &props.paint {
            Paint::Color(colour) => {
                let [red, green, blue, _] = colour.to_rgba().to_rgba8();
                [red, green, blue]
            }
            // Text that is filled with a pattern has no one colour.
            Paint::Pattern(_) => [0; 3],
        };
        let glyphs: Vec<Placed> = run
            .glyphs()
            .iter()
            .map(|glyph| {
                let [a, b, c, d, e, f] = (props.transform * glyph.transform()).as_coeffs();
                let advance = match &**glyph {
                    Glyph::Outline(outline) => outline.advance_width(),
                    Glyph::Type3(drawn) => drawn.advance_width(),
                };
                Placed { origin: Point { x: e, y: f }, across: Point { x: a, y: b }, upward: Point { x: c, y: d }, advance: advance.map(f64::from), text: glyph.as_unicode() }
            })
            .collect();
        let unit = width_unit(&glyphs);

        for (index, glyph) in glyphs.iter().enumerate() {
            let across = length(glyph.across);
            let upward = length(glyph.upward);
            // The direction the text runs in: along the glyph's width, or down its height.
            let direction = if vertical {
                if upward > 0.0 {
                    Point { x: -glyph.upward.x / upward, y: -glyph.upward.y / upward }
                } else {
                    Point { x: 0.0, y: 1.0 }
                }
            } else if across > 0.0 {
                Point { x: glyph.across.x / across, y: glyph.across.y / across }
            } else {
                Point { x: 1.0, y: 0.0 }
            };
            // The height of the letters: glyphs are described 1000 units high.
            let slant = if across > 0.0 && upward > 0.0 { ((glyph.across.x * glyph.upward.y - glyph.across.y * glyph.upward.x) / (across * upward)).abs() } else { 1.0 };
            let size = (unit * upward * slant).sqrt() * 1000.0;
            let next = glyphs.get(index + 1).map(|next| (next.origin.x - glyph.origin.x) * direction.x + (next.origin.y - glyph.origin.y) * direction.y);
            let advance = if vertical {
                // The file says how wide a glyph is, not how far down the next one goes.
                next.filter(|distance| *distance > 0.0).unwrap_or(size)
            } else {
                match glyph.advance {
                    Some(width) => width * unit,
                    None => next.filter(|distance| *distance > 0.0).unwrap_or(size * 0.5),
                }
            };

            let mut letters = String::new();
            // What the file says the stretch of glyphs stands for goes before what the glyphs
            // say: it is put where the first glyph is, and the others add nothing.
            let mut states_first = false;
            let mut states_more = false;
            match self.stated.iter_mut().rev().flatten().next() {
                Some(stated) => {
                    if !stated.placed {
                        stated.placed = true;
                        stated.start = Some((glyph.origin, direction, size));
                        letters.push_str(&stated.text);
                        states_first = true;
                    } else {
                        states_more = true;
                    }
                }
                None => match &glyph.text {
                    Some(BfString::Char(character)) => letters.push(*character),
                    Some(BfString::String(text)) => letters.push_str(text),
                    None => {
                        letters.push('\u{FFFD}');
                        self.page.unknown += 1;
                    }
                },
            }
            let mut spelled = String::with_capacity(letters.len());
            for character in letters.chars() {
                match ligature(character).or_else(|| crate::forms::plain_letters(character)) {
                    Some(parts) => spelled.push_str(parts),
                    // What cannot be shown is left out; a tab stays.
                    None if (character as u32) < 0x20 && character != '\t' => {}
                    None => spelled.push(character),
                }
            }
            // Several characters from one glyph share its width. The page shows text that is
            // read from the right the other way round, and so does the line until it is
            // complete (`in_reading_order`); what one glyph stands for is turned to fit in.
            let count = spelled.chars().count();
            if count > 1 && spelled.chars().any(|character| way(character) == Way::Right) {
                spelled = spelled.chars().rev().collect();
            }
            let whole = (count > 1).then(|| (glyph.origin, glyph.origin.along(direction, advance)));
            if states_first {
                self.stating = Some(Vec::new());
            }
            for (position, character) in spelled.chars().enumerate() {
                let part = advance / count as f64;
                self.put_part(character, glyph.origin.along(direction, part * position as f64), direction, part, size, vertical, whole);
            }
            if states_first {
                let placed = self.stating.take().unwrap_or_default();
                if let Some(stated) = self.stated.iter_mut().rev().flatten().next() {
                    stated.chars = placed;
                }
            }
            if states_more {
                // The text was put where the first glyph of the stretch is; it reaches as far
                // as the glyphs of the stretch do, while they stay on its line.
                let reach = self.stated.iter().rev().flatten().next().and_then(|stated| stated.start.map(|start| (start, stated.chars.clone())));
                if let Some(((start, along, height), placed)) = reach {
                    let end = glyph.origin.along(direction, advance);
                    let same_way = along.x * direction.x + along.y * direction.y > 0.9998;
                    let off = (-(end.x - start.x) * along.y + (end.y - start.y) * along.x).abs();
                    let ahead = (end.x - start.x) * along.x + (end.y - start.y) * along.y;
                    if same_way && off < OFF_BASELINE * height {
                        for (block, line, index) in placed {
                            if let Some(character) = self.page.blocks.get_mut(block).and_then(|block| block.lines.get_mut(line)).and_then(|line| line.chars.get_mut(index)) {
                                let (from, to) = character.glyph.unwrap_or((start, start));
                                let reached = (to.x - start.x) * along.x + (to.y - start.y) * along.y;
                                character.glyph = Some((from.min_along(start, along), if ahead > reached { end } else { to }));
                            }
                        }
                    }
                }
            }
            if count == 0 {
                // A glyph that adds no text still moves the pen.
                if let Some(pen) = &mut self.pen {
                    if pen.vertical == vertical && pen.direction.x * direction.x + pen.direction.y * direction.y > 0.9998 {
                        let ahead = (glyph.origin.x - pen.at.x) * pen.direction.x + (glyph.origin.y - pen.at.y) * pen.direction.y;
                        if ahead.abs() < WIDEST_SPACE * size {
                            pen.at = glyph.origin.along(direction, advance);
                        }
                    }
                }
            }
        }
    }
}

/// Read the text of a page.
pub fn read<'a>(page: &'a Page<'a>, cache: &InterpreterCache<'a>, settings: &InterpreterSettings) -> PageText {
    read_seeing(page, cache, settings, None)
}

/// Read the text of a page, and hand the pictures it draws to whoever takes them.
pub fn read_seeing<'a>(page: &'a Page<'a>, cache: &InterpreterCache<'a>, settings: &InterpreterSettings, pictures: Option<&mut dyn Pictures>) -> PageText {
    let (width, height) = shown_size(page);
    let mut gatherer = Gatherer::new(width, height);
    gatherer.pictures = pictures;
    let frame = hayro::kurbo::Rect::new(0.0, 0.0, width, height);
    let mut interpreter = Interpreter::new(page.initial_transform(true).to_kurbo(), frame, cache, page.xref(), settings.clone());
    interpret_page(page, &mut interpreter, &mut gatherer);
    let mut text = gatherer.page;
    for line in text.blocks.iter_mut().flat_map(|block| &mut block.lines) {
        in_reading_order(line);
    }
    text
}

/// Bring a line with Hebrew or Arabic in it from the order it is shown in into the order it is
/// read in. A page shows such text with its first letter on the right, and a file lists the
/// glyphs of a line from left to right.
fn in_reading_order(line: &mut Line) {
    let ways: Vec<Way> = line.chars.iter().map(|character| way(character.character)).collect();
    if !ways.contains(&Way::Right) {
        return;
    }
    let order = reading_order(&ways, reads_from_right(&ways));
    let mut chars: Vec<Option<Char>> = std::mem::take(&mut line.chars).into_iter().map(Some).collect();
    line.chars = order.into_iter().filter_map(|index| chars[index].take()).collect();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gatherer() -> Gatherer<'static> {
        Gatherer::new(600.0, 800.0)
    }

    const RIGHT: Point = Point { x: 1.0, y: 0.0 };

    fn write(gatherer: &mut Gatherer, text: &str, x: f64, y: f64, size: f64) -> f64 {
        let mut at = x;
        for character in text.chars() {
            gatherer.put(character, Point { x: at, y }, RIGHT, size * 0.5, size, false);
            at += size * 0.5;
        }
        at
    }

    #[test]
    fn a_moved_pen_is_a_space_and_a_far_one_a_new_line() {
        let mut page = gatherer();
        let end = write(&mut page, "Hello", 50.0, 100.0, 10.0);
        // 3 points further on: a third of the letter height.
        let end = write(&mut page, "world", end + 3.0, 100.0, 10.0);
        // Right behind it: no space.
        let end = write(&mut page, "!", end + 0.5, 100.0, 10.0);
        // Far to the right on the same baseline: the next cell of a table.
        write(&mut page, "42", end + 80.0, 100.0, 10.0);
        // The next line, and a paragraph much further down.
        write(&mut page, "second line", 50.0, 112.0, 10.0);
        write(&mut page, "far away", 50.0, 300.0, 10.0);
        let text = page.page.plain(false);
        assert_eq!(text, "Hello world!\n42\nsecond line\nfar away\n");
        assert_eq!(page.page.blocks.len(), 2);
        assert!(page.page.blocks[0].lines[0].chars[5].made_up);
    }

    #[test]
    fn bold_by_printing_twice_is_read_once() {
        let mut page = gatherer();
        for offset in [0.0, 0.3] {
            page.put('A', Point { x: 50.0 + offset, y: 100.0 }, RIGHT, 6.0, 10.0, false);
        }
        page.put('A', Point { x: 56.0, y: 100.0 }, RIGHT, 6.0, 10.0, false);
        assert_eq!(page.page.plain(true), "AA");
    }

    #[test]
    fn blocks_are_read_from_the_top() {
        let mut page = gatherer();
        write(&mut page, "right", 300.0, 100.0, 10.0);
        write(&mut page, "footer", 50.0, 700.0, 10.0);
        write(&mut page, "left", 50.0, 100.0, 10.0);
        // As it stands on the page: both words of the first row, far apart, and the footer far below.
        assert_eq!(page.page.plain(true), "left                                              right\n\n\n\n\n\nfooter");
        assert_eq!(page.page.plain(false), "right\nfooter\nleft\n");
        assert!(page.page.has_text());
    }

    #[test]
    fn text_in_any_direction_is_a_line() {
        let mut page = gatherer();
        let up = Point { x: 0.0, y: -1.0 };
        let mut at = Point { x: 100.0, y: 500.0 };
        for character in "Sideways text".chars() {
            page.put(character, at, up, 5.0, 10.0, false);
            at = at.along(up, 5.0);
        }
        assert_eq!(page.page.plain(false), "Sideways text\n");
        let bounds = page.page.blocks[0].bounds();
        assert!(bounds.height() > 60.0 && bounds.width() < 13.0);
    }

    #[test]
    fn text_that_runs_down_the_page_is_read_in_its_own_rows() {
        let mut page = gatherer();
        write(&mut page, "level text", 50.0, 100.0, 10.0);
        // Two lines running down the page: the second one stands to the left of the first.
        let down = Point { x: 0.0, y: 1.0 };
        for (text, x) in [("first line", 400.0), ("second line", 388.0)] {
            let mut at = Point { x, y: 200.0 };
            for character in text.chars() {
                page.put(character, at, down, 5.0, 10.0, false);
                at = at.along(down, 5.0);
            }
        }
        assert_eq!(page.page.plain(true), "level text\n\nfirst line\nsecond line");
    }

    #[test]
    fn text_that_cannot_be_seen_is_not_read() {
        let mut page = gatherer();
        write(&mut page, "seen", 50.0, 100.0, 10.0);
        write(&mut page, "beside the page", 700.0, 100.0, 10.0);
        page.limit(Bounds { x0: 0.0, y0: 150.0, x1: 600.0, y1: 400.0 });
        write(&mut page, "outside the area", 50.0, 120.0, 10.0);
        write(&mut page, "inside the area", 50.0, 200.0, 10.0);
        page.pop_clip();
        write(&mut page, "seen again", 50.0, 120.0, 10.0);
        assert_eq!(page.page.plain(false), "seen\ninside the area\nseen again\n");
    }

    #[test]
    fn rows_are_read_as_they_stand_on_the_page() {
        let mut page = gatherer();
        // Two columns, the right one first in the file; a heading over both.
        write(&mut page, "right one", 300.0, 120.0, 10.0);
        write(&mut page, "right two", 300.0, 132.0, 10.0);
        write(&mut page, "left one", 50.0, 120.0, 10.0);
        write(&mut page, "left two", 50.0, 132.0, 10.0);
        write(&mut page, "Heading", 50.0, 80.0, 10.0);
        let text = page.page.plain(true);
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines[0], "Heading");
        assert!(lines.contains(&"") && text.ends_with("left two                                          right two"), "{text:?}");
        let words: Vec<&str> = text.split_whitespace().collect();
        assert_eq!(words, ["Heading", "left", "one", "right", "one", "left", "two", "right", "two"]);
    }

    #[test]
    fn lines_from_the_right_are_read_from_the_right() {
        // As a page shows "שלום עולם: Hello 42" in a paragraph that runs from the right:
        // the Hebrew turned around, the English and the number as they are.
        let visual: Vec<char> = "Hello 42 :\u{5dd}\u{5dc}\u{5d5}\u{5e2} \u{5dd}\u{5d5}\u{5dc}\u{5e9}".chars().collect();
        let ways: Vec<Way> = visual.iter().map(|character| way(*character)).collect();
        assert!(reads_from_right(&ways));
        let read: String = reading_order(&ways, true).into_iter().map(|index| visual[index]).collect();
        assert_eq!(read, "\u{5e9}\u{5dc}\u{5d5}\u{5dd} \u{5e2}\u{5d5}\u{5dc}\u{5dd}: Hello 42");
        // A Hebrew word in an English sentence: only the word is turned.
        let visual: Vec<char> = "The word \u{5dd}\u{5d5}\u{5dc}\u{5e9} means peace".chars().collect();
        let ways: Vec<Way> = visual.iter().map(|character| way(*character)).collect();
        assert!(!reads_from_right(&ways));
        let read: String = reading_order(&ways, false).into_iter().map(|index| visual[index]).collect();
        assert_eq!(read, "The word \u{5e9}\u{5dc}\u{5d5}\u{5dd} means peace");
        // Nothing from the right: nothing changes.
        let plain: Vec<Way> = "plain text 123".chars().map(way).collect();
        assert_eq!(reading_order(&plain, false), (0..plain.len()).collect::<Vec<_>>());
    }

    #[test]
    fn text_strings_of_a_pdf() {
        assert_eq!(text_string(&[0xFE, 0xFF, 0x06, 0x44, 0x06, 0x27]), "\u{644}\u{627}");
        assert_eq!(text_string(&[0xFE, 0xFF, 0xD8, 0x3D, 0xDE, 0x00]), "\u{1F600}");
        assert_eq!(text_string(b"plain \x8d quoted \x8e"), "plain \u{201C} quoted \u{201D}");
        assert_eq!(text_string(&[0xEF, 0xBB, 0xBF, 0xC3, 0xA9]), "\u{e9}");
        assert_eq!(text_string(&[]), "");
    }

    #[test]
    fn the_width_unit_is_what_most_glyphs_agree_on() {
        let glyph = |across: f64| Placed { origin: Point { x: 0.0, y: 0.0 }, across: Point { x: across, y: 0.0 }, upward: Point { x: 0.0, y: -0.012 }, advance: Some(500.0), text: None };
        assert_eq!(width_unit(&[glyph(0.01), glyph(0.01), glyph(0.01)]), 0.01);
        assert_eq!(width_unit(&[glyph(0.01), glyph(0.0104), glyph(0.01), glyph(0.01)]), 0.01);
        // Nothing they agree on: as wide as high.
        assert_eq!(width_unit(&[glyph(0.010), glyph(0.011), glyph(0.013)]), 0.012);
    }
}
