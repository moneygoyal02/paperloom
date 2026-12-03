//! What a page draws, read one instruction after the other.
//!
//! The renderer of this crate draws pages and reads their text, but it does not say which
//! instruction of the file put a letter or a picture where it is. The tools that change what a
//! page draws - that take out what lies under a mark - have to know exactly that. So the
//! instructions are read here once more, with as much of their meaning as it takes to know
//! where things land: the transformations, the state of the text, the widths of the letters.
//!
//! Nothing here draws. What it concludes is checked against what the renderer sees
//! (`crate::redact`), and where this reader does not understand a font or an instruction it
//! says so (`Step::Unsure`, `Font::measurable`) instead of guessing.

use std::collections::HashMap;
use std::rc::Rc;

use paperloom_core::lopdf::content::{Content, Operation};
use paperloom_core::lopdf::{Dictionary, Document, Object, ObjectId, Stream};
use paperloom_core::metrics;
use paperloom_core::pages::{number, Matrix, Rect};
use paperloom_core::pdf::inherited;

/// No stream of instructions is unpacked to more than this.
pub const LARGEST_CONTENT: usize = 128 * 1024 * 1024;

pub const IDENTITY: Matrix = Matrix([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);

/// How far a letter reaches above and below its baseline, in parts of its size: the same
/// values the reader of pages uses for its boxes (`crate::text`).
pub const ASCENT: f64 = 0.95;
pub const DESCENT: f64 = 0.25;

pub type Point = (f64, f64);
/// Four corners, going round.
pub type Quad = [Point; 4];

/// The bytes of a stream as they are before any compression.
pub fn plain(stream: &Stream) -> Option<Vec<u8>> {
    stream.get_plain_content_with_limit(LARGEST_CONTENT).ok()
}

/// Everything a page draws, as one run of bytes: its streams one after the other.
pub fn page_bytes(document: &Document, page: ObjectId) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    for id in document.get_page_contents(page) {
        let Ok(Object::Stream(stream)) = document.get_object(id) else { continue };
        bytes.extend_from_slice(&plain(stream)?);
        if bytes.len() > LARGEST_CONTENT {
            return None;
        }
        bytes.push(b'\n');
    }
    Some(bytes)
}

/// The instructions in a run of bytes; nothing when they cannot be read to the end.
pub fn read(bytes: &[u8]) -> Option<Vec<Operation>> {
    Content::decode(bytes).ok().map(|content| content.operations)
}

/// Instructions as bytes again.
pub fn written(operations: Vec<Operation>) -> Option<Vec<u8>> {
    Content { operations }.encode().ok()
}

/// The matrix six numbers stand for.
pub fn matrix_of(operands: &[Object]) -> Option<Matrix> {
    if operands.len() < 6 {
        return None;
    }
    let mut values = [0.0; 6];
    for (value, operand) in values.iter_mut().zip(operands) {
        *value = number(operand)?;
    }
    Some(Matrix(values))
}

/// The corners of a rectangle after a transformation.
pub fn quad_of(rect: &Rect, matrix: &Matrix) -> Quad {
    [matrix.apply(rect.x0, rect.y0), matrix.apply(rect.x1, rect.y0), matrix.apply(rect.x1, rect.y1), matrix.apply(rect.x0, rect.y1)]
}

/// The smallest upright rectangle around some points.
pub fn around(points: &[Point]) -> Rect {
    let mut rect = Rect { x0: f64::INFINITY, y0: f64::INFINITY, x1: f64::NEG_INFINITY, y1: f64::NEG_INFINITY };
    for &(x, y) in points {
        rect.x0 = rect.x0.min(x);
        rect.y0 = rect.y0.min(y);
        rect.x1 = rect.x1.max(x);
        rect.y1 = rect.y1.max(y);
    }
    rect
}

/// The transformation that undoes `matrix`; nothing for one that flattens everything.
pub fn inverse(matrix: &Matrix) -> Option<Matrix> {
    let [a, b, c, d, e, f] = matrix.0;
    let determinant = a * d - b * c;
    if !determinant.is_finite() || determinant.abs() < 1e-12 {
        return None;
    }
    Some(Matrix([d / determinant, -b / determinant, -c / determinant, a / determinant, (c * f - d * e) / determinant, (b * e - a * f) / determinant]))
}

/// How much of the area inside four corners lies in an upright rectangle: 0 to 1. Corners that
/// enclose no area share nothing.
pub fn share_inside(quad: &Quad, rect: &Rect) -> f64 {
    let area = |points: &[Point]| -> f64 {
        let mut twice = 0.0;
        for index in 0..points.len() {
            let (x0, y0) = points[index];
            let (x1, y1) = points[(index + 1) % points.len()];
            twice += x0 * y1 - x1 * y0;
        }
        (twice / 2.0).abs()
    };
    let whole = area(quad);
    if whole <= 1e-12 {
        return 0.0;
    }
    // Cut the corners down to the rectangle, one side after the other.
    let mut inside: Vec<Point> = quad.to_vec();
    let sides: [(usize, f64, bool); 4] = [(0, rect.x0, true), (0, rect.x1, false), (1, rect.y0, true), (1, rect.y1, false)];
    for (axis, limit, keep_above) in sides {
        let value = |point: &Point| if axis == 0 { point.0 } else { point.1 };
        let keeps = |point: &Point| if keep_above { value(point) >= limit } else { value(point) <= limit };
        let mut cut: Vec<Point> = Vec::with_capacity(inside.len() + 2);
        for index in 0..inside.len() {
            let current = inside[index];
            let next = inside[(index + 1) % inside.len()];
            let (current_in, next_in) = (keeps(&current), keeps(&next));
            if current_in {
                cut.push(current);
            }
            if current_in != next_in {
                let along = (limit - value(&current)) / (value(&next) - value(&current));
                cut.push((current.0 + (next.0 - current.0) * along, current.1 + (next.1 - current.1) * along));
            }
        }
        inside = cut;
        if inside.len() < 3 {
            return 0.0;
        }
    }
    (area(&inside) / whole).clamp(0.0, 1.0)
}

/// The middle of four corners.
pub fn middle(quad: &Quad) -> Point {
    (quad.iter().map(|point| point.0).sum::<f64>() / 4.0, quad.iter().map(|point| point.1).sum::<f64>() / 4.0)
}

pub fn holds(rect: &Rect, point: Point) -> bool {
    point.0 >= rect.x0 && point.0 <= rect.x1 && point.1 >= rect.y0 && point.1 <= rect.y1
}

pub fn touch(first: &Rect, second: &Rect) -> bool {
    first.x0 <= second.x1 && second.x0 <= first.x1 && first.y0 <= second.y1 && second.y0 <= first.y1
}

/// True when `inner` lies wholly in `outer`.
pub fn within(inner: &Rect, outer: &Rect) -> bool {
    inner.x0 >= outer.x0 && inner.x1 <= outer.x1 && inner.y0 >= outer.y0 && inner.y1 <= outer.y1
}

// --------------------------------------------------------------------------- names

/// What a stream of instructions calls its fonts, pictures and settings.
#[derive(Clone)]
pub struct Names {
    resources: Dictionary,
}

impl Names {
    pub fn new(resources: Dictionary) -> Self {
        Self { resources }
    }

    /// The names of a page: its own, or those it takes from the pages above it.
    pub fn of_page(document: &Document, page: ObjectId) -> Self {
        let resources = inherited(document, page, b"Resources")
            .and_then(|value| document.dereference(&value).ok().and_then(|(_, value)| value.as_dict().ok().cloned()))
            .unwrap_or_default();
        Self { resources }
    }

    /// The names of a form, if it brings any; a form without takes those of whoever draws it.
    pub fn of_form(document: &Document, form: &Stream) -> Option<Self> {
        let resources = form.dict.get(b"Resources").ok()?;
        let (_, resources) = document.dereference(resources).ok()?;
        Some(Self { resources: resources.as_dict().ok()?.clone() })
    }

    fn group<'a>(&'a self, document: &'a Document, category: &[u8]) -> Option<&'a Dictionary> {
        let group = self.resources.get(category).ok()?;
        document.dereference(group).ok()?.1.as_dict().ok()
    }

    /// What `name` stands for in the list `category`: the object, and its number when it has one.
    pub fn find<'a>(&'a self, document: &'a Document, category: &[u8], name: &[u8]) -> Option<(Option<ObjectId>, &'a Object)> {
        let entry = self.group(document, category)?.get(name).ok()?;
        document.dereference(entry).ok()
    }

    /// Every name of the list `category`.
    pub fn taken(&self, document: &Document, category: &[u8]) -> Vec<Vec<u8>> {
        self.group(document, category).map(|group| group.iter().map(|(name, _)| name.clone()).collect()).unwrap_or_default()
    }

    /// The same names with more of the list `category`: a dictionary of resources that belongs
    /// to nobody else. The list is copied, because a file may share one list between many pages.
    pub fn with_more(&self, document: &Document, category: &[u8], more: &[(Vec<u8>, ObjectId)]) -> Dictionary {
        let mut resources = self.resources.clone();
        let mut group = self.group(document, category).cloned().unwrap_or_default();
        for (name, target) in more {
            group.set(name.clone(), Object::Reference(*target));
        }
        resources.set(category.to_vec(), Object::Dictionary(group));
        resources
    }

    /// The same names without some of the list `category`, as a dictionary of resources that
    /// belongs to nobody else.
    pub fn with_fewer(&self, document: &Document, category: &[u8], fewer: &[Vec<u8>]) -> Dictionary {
        let mut resources = self.resources.clone();
        let mut group = self.group(document, category).cloned().unwrap_or_default();
        for name in fewer {
            group.remove(name);
        }
        resources.set(category.to_vec(), Object::Dictionary(group));
        resources
    }
}

// --------------------------------------------------------------------------- fonts

/// How the bytes of a string are cut into codes.
#[derive(Debug, Clone, PartialEq)]
enum Coding {
    /// One byte each: every font that is not put together from others.
    One,
    /// Two bytes each.
    Two,
    /// As the font's table says: codes of `length` bytes between `low` and `high`.
    Ranges(Vec<(usize, u32, u32)>),
}

#[derive(Debug, Clone, PartialEq)]
enum Widths {
    /// A list that starts at code `first`.
    Listed { first: u32, widths: Vec<f64>, missing: f64 },
    /// One of the fonts every reader brings, which a file may use without saying how wide
    /// its letters are: the table starts at code 32.
    BuiltIn(&'static [u16; 224]),
    /// Every letter the same.
    Fixed(f64),
    /// By the number a code stands for in the font.
    Numbered { default: f64, widths: HashMap<u32, f64>, numbers: Numbers },
}

/// Which number of the font a code stands for.
#[derive(Debug, Clone, PartialEq)]
enum Numbers {
    /// Its own.
    Same,
    /// Codes from `low` to `high` stand for the numbers from `first` on.
    Ranges(Vec<(u32, u32, u32)>),
}

/// What it takes to know where the letters of a font land.
#[derive(Debug, Clone, PartialEq)]
pub struct Font {
    coding: Coding,
    widths: Widths,
    /// What one unit of the widths is, in parts of the font size: a thousandth, except for a
    /// font whose letters are drawings of the file.
    unit: f64,
    /// False for a font this reader cannot follow: text in it cannot be taken apart here.
    pub measurable: bool,
    /// Whether text in the font runs down the page instead of along its line; nothing when that
    /// cannot be told.
    pub runs_down: Option<bool>,
    /// What the file says about the look of the font.
    pub look: Look,
}

/// The look of a font, as far as a file says: its name and its kind.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Look {
    /// The name without what a file puts before the name of a font it holds only a part of.
    pub name: String,
    pub bold: bool,
    pub italic: bool,
    pub serif: bool,
    /// Every letter is as wide as every other.
    pub fixed: bool,
}

impl Look {
    fn of(document: &Document, font: &Dictionary) -> Self {
        let resolved = |holder: &Dictionary, key: &[u8]| holder.get(key).ok().and_then(|value| document.dereference(value).ok()).map(|(_, value)| value.clone());
        // A font that is put together from others says what it looks like in the first of them.
        let described = match resolved(font, b"DescendantFonts").as_ref().and_then(|list| list.as_array().ok()).and_then(|list| list.first()).and_then(|first| document.dereference(first).ok()) {
            Some((_, Object::Dictionary(descendant))) => descendant.clone(),
            _ => font.clone(),
        };
        let full = font.get(b"BaseFont").and_then(Object::as_name).map(|name| String::from_utf8_lossy(name).into_owned()).unwrap_or_default();
        let name = full.split_once('+').map_or(full.as_str(), |(_, rest)| rest).to_string();
        let lower = name.to_ascii_lowercase();
        let mut look = Look {
            bold: ["bold", "black", "heavy", "semibold", "demi"].iter().any(|word| lower.contains(word)),
            italic: lower.contains("italic") || lower.contains("oblique"),
            serif: lower.contains("times") || lower.contains("serif") && !lower.contains("sans") || lower.contains("georgia") || lower.contains("garamond") || lower.contains("roman"),
            fixed: lower.contains("courier") || lower.contains("mono") || lower.contains("consolas"),
            name,
        };
        if let Some(Object::Dictionary(descriptor)) = resolved(&described, b"FontDescriptor") {
            let flags = descriptor.get(b"Flags").ok().and_then(number).unwrap_or(0.0) as u32;
            look.fixed |= flags & 1 != 0;
            look.serif |= flags & 2 != 0;
            look.italic |= flags & 64 != 0;
            look.bold |= flags & 0x40000 != 0 || descriptor.get(b"FontWeight").ok().and_then(number).is_some_and(|weight| weight >= 600.0);
        }
        look
    }
}

/// How wide the letters of the font Symbol are, from code 32 on, in thousandths of their size: one of the fonts
/// every reader brings, which a file may use without saying so itself.
const SYMBOL: [u16; 224] = [
    250, 333, 713, 500, 549, 833, 778, 439, 333, 333, 500, 549, 250, 549, 250, 278,
    500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 278, 278, 549, 549, 549, 444,
    549, 722, 667, 722, 612, 611, 763, 603, 722, 333, 631, 722, 686, 889, 722, 722,
    768, 741, 556, 592, 611, 690, 439, 768, 645, 795, 611, 333, 863, 333, 658, 500,
    500, 631, 549, 549, 494, 439, 521, 411, 603, 329, 603, 549, 549, 576, 521, 549,
    549, 521, 549, 603, 439, 576, 713, 686, 493, 686, 494, 480, 200, 480, 549, 460,
    460, 460, 460, 460, 460, 460, 460, 460, 460, 460, 460, 460, 460, 460, 460, 460,
    460, 460, 460, 460, 460, 460, 460, 460, 460, 460, 460, 460, 460, 460, 460, 460,
    250, 620, 247, 549, 167, 713, 500, 753, 753, 753, 753, 1042, 713, 603, 987, 603,
    400, 549, 411, 549, 549, 576, 494, 460, 549, 549, 549, 549, 1000, 603, 1000, 658,
    823, 686, 795, 987, 768, 768, 823, 768, 768, 713, 713, 713, 713, 713, 713, 713,
    768, 713, 790, 790, 890, 823, 549, 549, 713, 603, 603, 1042, 987, 603, 987, 603,
    494, 329, 790, 790, 786, 713, 384, 384, 384, 384, 384, 384, 494, 494, 494, 494,
    460, 329, 274, 686, 686, 686, 384, 549, 384, 384, 384, 384, 494, 494, 494, 460,
];

/// The same for the font ZapfDingbats.
const ZAPF_DINGBATS: [u16; 224] = [
    278, 974, 961, 974, 980, 719, 789, 790, 791, 690, 960, 939, 549, 855, 911, 933,
    911, 945, 974, 755, 846, 762, 761, 571, 677, 763, 760, 759, 754, 494, 552, 537,
    577, 692, 786, 788, 788, 790, 793, 794, 816, 823, 789, 841, 823, 833, 816, 831,
    923, 744, 723, 749, 790, 792, 695, 776, 768, 792, 759, 707, 708, 682, 701, 826,
    815, 789, 789, 707, 687, 696, 689, 786, 787, 713, 791, 785, 791, 873, 761, 762,
    762, 759, 759, 892, 892, 788, 784, 438, 138, 277, 415, 392, 392, 668, 668, 788,
    788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788,
    788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788,
    788, 732, 544, 544, 910, 667, 760, 760, 776, 595, 694, 626, 788, 788, 788, 788,
    788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788,
    788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788, 788,
    788, 788, 788, 788, 894, 838, 1016, 458, 748, 924, 748, 918, 927, 928, 928, 834,
    873, 828, 924, 924, 917, 930, 931, 463, 883, 836, 836, 867, 867, 696, 696, 874,
    788, 874, 760, 946, 771, 865, 771, 888, 967, 888, 831, 873, 927, 970, 788, 788,
];

/// The names under which files use the fonts every reader brings, without the styles.
fn built_in(name: &[u8]) -> Option<Widths> {
    let name = String::from_utf8_lossy(name);
    // A file may name a part of a font it holds: "ABCDEF+Helvetica".
    let name = name.split_once('+').map_or(name.as_ref(), |(_, rest)| rest);
    let lower = name.to_ascii_lowercase().replace([' ', '-', ',', '_'], "");
    let bold = lower.contains("bold");
    let italic = lower.contains("italic") || lower.contains("oblique");
    let family = lower.replace("bold", "").replace("italic", "").replace("oblique", "").replace("regular", "").replace("roman", "").replace("mt", "").replace("ps", "");
    Some(match family.as_str() {
        "helvetica" | "arial" => Widths::BuiltIn(if bold { &metrics::HELVETICA_BOLD } else { &metrics::HELVETICA }),
        "times" | "timesnew" => Widths::BuiltIn(match (bold, italic) {
            (false, false) => &metrics::TIMES,
            (true, false) => &metrics::TIMES_BOLD,
            (false, true) => &metrics::TIMES_ITALIC,
            (true, true) => &metrics::TIMES_BOLD_ITALIC,
        }),
        "courier" | "couriernew" => Widths::Fixed(f64::from(metrics::COURIER)),
        "symbol" => Widths::BuiltIn(&SYMBOL),
        "zapfdingbats" => Widths::BuiltIn(&ZAPF_DINGBATS),
        _ => return None,
    })
}

fn numbers_of(document: &Document, object: &Object) -> Option<Vec<f64>> {
    let (_, object) = document.dereference(object).ok()?;
    object.as_array().ok()?.iter().map(|part| document.dereference(part).ok().and_then(|(_, part)| number(part))).collect()
}

/// A whole number written as the bytes of a string, first byte first.
fn code_of(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0u32, |code, byte| (code << 8) | u32::from(*byte))
}

/// The table a font brings to say how its strings are cut into codes and which number of the
/// font each code stands for. Nothing for a table that builds on another one, or that writes
/// from top to bottom.
fn read_table(text: &[u8]) -> Option<(Coding, Numbers)> {
    // The table is a small program; only its lists of ranges are read here.
    let mut words: Vec<Vec<u8>> = Vec::new();
    let mut position = 0;
    while position < text.len() {
        let byte = text[position];
        if byte.is_ascii_whitespace() {
            position += 1;
        } else if byte == b'%' {
            while position < text.len() && text[position] != b'\n' && text[position] != b'\r' {
                position += 1;
            }
        } else if byte == b'<' && text.get(position + 1) != Some(&b'<') {
            let end = text[position..].iter().position(|byte| *byte == b'>').map_or(text.len(), |offset| position + offset);
            let digits: Vec<u8> = text[position + 1..end].iter().copied().filter(u8::is_ascii_hexdigit).collect();
            let mut word = vec![b'<'];
            for pair in digits.chunks(2) {
                let high = (pair[0] as char).to_digit(16).unwrap_or(0) as u8;
                let low = pair.get(1).map_or(0, |digit| (*digit as char).to_digit(16).unwrap_or(0) as u8);
                word.push(high << 4 | low);
            }
            words.push(word);
            position = end + 1;
        } else {
            let start = position;
            position += 1;
            while position < text.len() && !text[position].is_ascii_whitespace() && !matches!(text[position], b'<' | b'[' | b']' | b'/' | b'(' | b'%') {
                position += 1;
            }
            words.push(text[start..position].to_vec());
        }
    }
    let hex = |word: &Vec<u8>| -> Option<(usize, u32)> { (word.first() == Some(&b'<') && word.len() > 1 && word.len() <= 5).then(|| (word.len() - 1, code_of(&word[1..]))) };
    let whole = |word: &Vec<u8>| -> Option<u32> { std::str::from_utf8(word).ok()?.parse().ok() };

    let mut lengths: Vec<(usize, u32, u32)> = Vec::new();
    let mut ranges: Vec<(u32, u32, u32)> = Vec::new();
    let mut index = 0;
    while index < words.len() {
        match words[index].as_slice() {
            b"usecmap" => return None,
            b"/WMode" if words.get(index + 1).and_then(whole) == Some(1) => return None,
            b"begincodespacerange" => {
                index += 1;
                while index + 1 < words.len() && words[index] != b"endcodespacerange" {
                    let (length, low) = hex(&words[index])?;
                    let (_, high) = hex(&words[index + 1])?;
                    lengths.push((length, low, high));
                    index += 2;
                }
            }
            b"begincidrange" => {
                index += 1;
                while index + 2 < words.len() && words[index] != b"endcidrange" {
                    let (_, low) = hex(&words[index])?;
                    let (_, high) = hex(&words[index + 1])?;
                    ranges.push((low, high, whole(&words[index + 2])?));
                    index += 3;
                }
            }
            b"begincidchar" => {
                index += 1;
                while index + 1 < words.len() && words[index] != b"endcidchar" {
                    let (_, code) = hex(&words[index])?;
                    ranges.push((code, code, whole(&words[index + 1])?));
                    index += 2;
                }
            }
            _ => {}
        }
        index += 1;
    }
    if lengths.is_empty() {
        return None;
    }
    Some((Coding::Ranges(lengths), Numbers::Ranges(ranges)))
}

impl Font {
    /// A font nothing is known about.
    fn unknown() -> Self {
        Self { coding: Coding::One, widths: Widths::Fixed(0.0), unit: 0.001, measurable: false, runs_down: None, look: Look::default() }
    }

    /// Read what a file says about one of its fonts.
    pub fn of(document: &Document, font: &Dictionary) -> Self {
        let mut read = Self::measured(document, font);
        read.look = Look::of(document, font);
        read
    }

    /// Which way the text of a font that is put together from others runs, as far as the table
    /// it names says: the tables every reader knows end in "-H" or "-V".
    fn way_of_composite(document: &Document, font: &Dictionary) -> Option<bool> {
        match document.dereference(font.get(b"Encoding").ok()?).ok()?.1 {
            Object::Name(name) => Some(name.ends_with(b"-V") || name == b"V"),
            Object::Stream(table) => {
                let text = plain(table)?;
                let has = |words: &[u8]| text.windows(words.len()).any(|window| window == words);
                if has(b"usecmap") {
                    None
                } else {
                    Some(has(b"/WMode 1"))
                }
            }
            _ => None,
        }
    }

    fn measured(document: &Document, font: &Dictionary) -> Self {
        let kind = font.get(b"Subtype").and_then(Object::as_name).unwrap_or(b"");
        match kind {
            b"Type0" => Self::composite(document, font).unwrap_or_else(|| Self { runs_down: Self::way_of_composite(document, font), ..Self::unknown() }),
            b"Type3" => {
                let widths = Self::listed(document, font, None);
                // The drawings of the letters have a scale of their own; one that turns or
                // slants them is not followed here.
                let scale = font.get(b"FontMatrix").ok().and_then(|matrix| numbers_of(document, matrix)).filter(|matrix| matrix.len() == 6);
                match (widths, scale) {
                    (Some(widths), Some(scale)) if scale[1] == 0.0 && scale[2] == 0.0 && scale[0] != 0.0 => Self { coding: Coding::One, widths, unit: scale[0], measurable: true, runs_down: Some(false), look: Look::default() },
                    (Some(widths), None) => Self { coding: Coding::One, widths, unit: 0.001, measurable: true, runs_down: Some(false), look: Look::default() },
                    _ => Self { runs_down: Some(false), ..Self::unknown() },
                }
            }
            _ => {
                let name = font.get(b"BaseFont").and_then(Object::as_name).unwrap_or(b"");
                let missing = font
                    .get(b"FontDescriptor")
                    .ok()
                    .and_then(|descriptor| document.dereference(descriptor).ok())
                    .and_then(|(_, descriptor)| descriptor.as_dict().ok())
                    .and_then(|descriptor| descriptor.get(b"MissingWidth").ok())
                    .and_then(number);
                match Self::listed(document, font, missing).or_else(|| built_in(name)) {
                    Some(widths) => Self { coding: Coding::One, widths, unit: 0.001, measurable: true, runs_down: Some(false), look: Look::default() },
                    // A font that is not put together from others writes along its line.
                    None => Self { runs_down: Some(false), ..Self::unknown() },
                }
            }
        }
    }

    fn listed(document: &Document, font: &Dictionary, missing: Option<f64>) -> Option<Widths> {
        let widths = numbers_of(document, font.get(b"Widths").ok()?)?;
        let first = font.get(b"FirstChar").ok().and_then(|first| document.dereference(first).ok()).and_then(|(_, first)| number(first)).unwrap_or(0.0);
        (first >= 0.0).then(|| Widths::Listed { first: first as u32, widths, missing: missing.unwrap_or(0.0) })
    }

    fn composite(document: &Document, font: &Dictionary) -> Option<Self> {
        let (coding, numbers) = match document.dereference(font.get(b"Encoding").ok()?).ok()?.1 {
            Object::Name(name) if name == b"Identity-H" => (Coding::Two, Numbers::Same),
            Object::Stream(table) => read_table(&plain(table)?)?,
            // A table that is not in the file (or one that writes downwards) is not followed.
            _ => return None,
        };
        let (_, descendants) = document.dereference(font.get(b"DescendantFonts").ok()?).ok()?;
        let (_, descendant) = document.dereference(descendants.as_array().ok()?.first()?).ok()?;
        let descendant = descendant.as_dict().ok()?;
        let default = descendant.get(b"DW").ok().and_then(|width| document.dereference(width).ok()).and_then(|(_, width)| number(width)).unwrap_or(1000.0);
        let mut widths: HashMap<u32, f64> = HashMap::new();
        if let Ok(list) = descendant.get(b"W") {
            let (_, list) = document.dereference(list).ok()?;
            let list = list.as_array().ok()?;
            let mut index = 0;
            while index < list.len() {
                let first = number(document.dereference(&list[index]).ok()?.1)? as u32;
                let (_, next) = document.dereference(list.get(index + 1)?).ok()?;
                match next {
                    Object::Array(run) => {
                        for (offset, width) in run.iter().enumerate() {
                            widths.insert(first + offset as u32, number(document.dereference(width).ok()?.1)?);
                        }
                        index += 2;
                    }
                    last => {
                        let last = number(last)? as u32;
                        let width = number(document.dereference(list.get(index + 2)?).ok()?.1)?;
                        // A list that names more numbers than a font can have is not a list of widths.
                        if last < first || last - first > 70_000 {
                            return None;
                        }
                        for cid in first..=last {
                            widths.insert(cid, width);
                        }
                        index += 3;
                    }
                }
            }
        }
        Some(Self { coding, widths: Widths::Numbered { default, widths, numbers }, unit: 0.001, measurable: true, runs_down: Some(false), look: Look::default() })
    }

    /// The codes of a string: where each starts, how many bytes it has, and its number.
    pub fn codes(&self, bytes: &[u8]) -> Vec<(usize, usize, u32)> {
        match &self.coding {
            Coding::One => bytes.iter().enumerate().map(|(position, byte)| (position, 1, u32::from(*byte))).collect(),
            Coding::Two => bytes.chunks(2).enumerate().map(|(index, pair)| (index * 2, pair.len(), code_of(pair))).collect(),
            Coding::Ranges(ranges) => {
                let mut codes = Vec::new();
                let mut position = 0;
                while position < bytes.len() {
                    let found = (1..=4usize.min(bytes.len() - position)).find(|&length| {
                        let code = code_of(&bytes[position..position + length]);
                        ranges.iter().any(|&(wanted, low, high)| wanted == length && code >= low && code <= high)
                    });
                    // Bytes that fit no range are one code of the shortest length there is.
                    let length = found.unwrap_or_else(|| ranges.iter().map(|range| range.0).min().unwrap_or(1).min(bytes.len() - position).max(1));
                    codes.push((position, length, code_of(&bytes[position..position + length])));
                    position += length;
                }
                codes
            }
        }
    }

    /// How wide the letter of a code is, in parts of the font size.
    pub fn width(&self, code: u32) -> f64 {
        let width = match &self.widths {
            Widths::Listed { first, widths, missing } => code.checked_sub(*first).and_then(|index| widths.get(index as usize)).copied().unwrap_or(*missing),
            Widths::BuiltIn(table) => code.checked_sub(u32::from(metrics::FIRST_CODE)).and_then(|index| table.get(index as usize)).map_or(0.0, |width| f64::from(*width)),
            Widths::Fixed(width) => *width,
            Widths::Numbered { default, widths, numbers } => {
                let number = match numbers {
                    Numbers::Same => Some(code),
                    Numbers::Ranges(ranges) => ranges.iter().find(|(low, high, _)| code >= *low && code <= *high).map(|(low, _, first)| first + (code - low)),
                };
                number.and_then(|number| widths.get(&number)).copied().unwrap_or(*default)
            }
        };
        width * self.unit
    }
}

/// The fonts of a document that have been read, by the number of their object.
#[derive(Default)]
pub struct Fonts {
    known: HashMap<ObjectId, Rc<Font>>,
}

impl Fonts {
    fn get(&mut self, document: &Document, id: Option<ObjectId>, object: &Object) -> Rc<Font> {
        let read = |object: &Object| Rc::new(object.as_dict().map_or_else(|_| Font::unknown(), |font| Font::of(document, font)));
        match id {
            Some(id) => self.known.entry(id).or_insert_with(|| read(object)).clone(),
            None => read(object),
        }
    }
}

// --------------------------------------------------------------------------- the state

#[derive(Clone)]
pub struct State {
    /// From the coordinates the instructions use to those of the page.
    pub ctm: Matrix,
    font: Option<Rc<Font>>,
    size: f64,
    letter_space: f64,
    word_space: f64,
    /// How much letters are stretched sideways: 1 for not at all.
    stretch: f64,
    leading: f64,
    rise: f64,
    line_width: f64,
    /// The pattern areas are filled with, and the one lines are drawn with, where one is set.
    fill_pattern: Option<Vec<u8>>,
    stroke_pattern: Option<Vec<u8>>,
}

impl State {
    pub fn new(ctm: Matrix) -> Self {
        Self { ctm, font: None, size: 0.0, letter_space: 0.0, word_space: 0.0, stretch: 1.0, leading: 0.0, rise: 0.0, line_width: 1.0, fill_pattern: None, stroke_pattern: None }
    }
}

/// One letter that an instruction shows.
#[derive(Debug, Clone)]
pub struct Letter {
    /// Which string of the instruction it is in: its place in the list of `TJ`, 0 otherwise.
    pub element: usize,
    /// Where its code starts in that string, and how many bytes the code has.
    pub start: usize,
    pub length: usize,
    /// Where it starts on its baseline, on the page.
    pub origin: Point,
    /// Its box on the page: below and above where it starts, above and below where it ends.
    pub corners: Quad,
    /// How far it moves the text on, as the number that `TJ` takes for a move the other way.
    pub advance: f64,
}

/// What an instruction does, as far as someone who takes things out of a page has to know.
#[derive(Debug)]
pub enum Step {
    /// Nothing that shows by itself.
    Plain,
    /// A piece of a path that is not painted yet.
    Path,
    /// The path that was built ends here.
    Paint {
        /// What it covers on the page; nothing for a path without a point.
        bounds: Option<Rect>,
        /// It is filled or drawn; a path that only ends is not.
        paints: bool,
        /// What follows is drawn only inside it.
        clips: bool,
        /// It is painted with a pattern that is a drawing of its own.
        tiled: bool,
    },
    /// Letters are shown.
    Text(Vec<Letter>),
    /// Something that has a name is drawn: a picture or a form.
    Named,
    /// A picture that is written out inside the instructions.
    Inline,
    /// A blend of colours fills what may be drawn on.
    Shading,
    MarkBegin,
    MarkEnd,
    /// Something this reader cannot follow: text in a font it does not know, or without a font.
    Unsure(&'static str),
}

/// Follows the instructions of one stream.
pub struct Machine {
    pub state: State,
    stack: Vec<State>,
    text: Matrix,
    line: Matrix,
    path: Vec<Point>,
    clip_pending: bool,
}

const FILLS: [&str; 7] = ["f", "F", "f*", "B", "B*", "b", "b*"];
const STROKES: [&str; 6] = ["S", "s", "B", "B*", "b", "b*"];

impl Machine {
    pub fn new(state: State) -> Self {
        Self { state, stack: Vec::new(), text: IDENTITY, line: IDENTITY, path: Vec::new(), clip_pending: false }
    }

    /// The font that is set, if one is.
    pub fn font(&self) -> Option<&Font> {
        self.state.font.as_deref()
    }

    /// The area on the page that a string of `bytes` bytes shown now cannot reach out of, however
    /// wide its letters are: for text in a font this reader cannot measure. `before` is how many
    /// bytes of such text were shown since the place of the text was last set. The answer is a
    /// rectangle for text that runs along its line, or one for text that runs down the page -
    /// or both, where the font does not say which way its text runs - each as four corners.
    pub fn reach_of(&self, bytes: usize, before: usize) -> Vec<Quad> {
        let onto_page = self.text.then(&self.state.ctm);
        let size = self.state.size.abs();
        // No letter is wider than its font is high - a little more, to be sure - and the gaps a file asks for come on top.
        let step = 1.2 * size + self.state.letter_space.abs() + self.state.word_space.abs();
        let (along, behind) = (bytes as f64 * step * self.state.stretch.abs().max(1.0), before as f64 * step * self.state.stretch.abs().max(1.0));
        let rise = self.state.rise;
        let corner = |x: f64, y: f64| onto_page.apply(x, y);
        let level = [corner(-0.2 * size, rise - DESCENT * size), corner(-0.2 * size, rise + ASCENT * size), corner(behind + along, rise + ASCENT * size), corner(behind + along, rise - DESCENT * size)];
        let down = [corner(-size, rise + size), corner(size, rise + size), corner(size, rise - behind - along), corner(-size, rise - behind - along)];
        match self.state.font.as_ref().and_then(|font| font.runs_down) {
            Some(false) => vec![level],
            Some(true) => vec![down],
            None => vec![level, down],
        }
    }

    /// The size text is written at: the size that is set, as the transformations in force make it on the page.
    pub fn size_on_page(&self) -> f64 {
        let onto_page = self.text.then(&self.state.ctm);
        let (x0, y0) = onto_page.apply(0.0, 0.0);
        let (x1, y1) = onto_page.apply(0.0, self.state.size);
        (x1 - x0).hypot(y1 - y0)
    }

    fn value(operands: &[Object], index: usize) -> f64 {
        operands.get(index).and_then(number).unwrap_or(0.0)
    }

    fn point(&mut self, operands: &[Object], index: usize) {
        let point = self.state.ctm.apply(Self::value(operands, index), Self::value(operands, index + 1));
        self.path.push(point);
    }

    fn move_line(&mut self, x: f64, y: f64) {
        self.line = Matrix([1.0, 0.0, 0.0, 1.0, x, y]).then(&self.line);
        self.text = self.line;
    }

    fn tiled(&self, document: &Document, names: &Names, pattern: &Option<Vec<u8>>) -> bool {
        let Some(name) = pattern else { return false };
        match names.find(document, b"Pattern", name) {
            // A pattern that is a stream is a drawing; one that is not is a blend of colours.
            Some((_, Object::Stream(_))) => true,
            Some(_) => false,
            None => true,
        }
    }

    /// Show one string: its letters, and the text moves on.
    fn show(&mut self, bytes: &[u8], element: usize, letters: &mut Vec<Letter>) -> Result<(), &'static str> {
        let font = self.state.font.clone().ok_or("text without a font")?;
        if !font.measurable {
            return Err("text in a font whose letters cannot be measured");
        }
        let (size, stretch) = (self.state.size, self.state.stretch);
        for (start, length, code) in font.codes(bytes) {
            let width = font.width(code) * size;
            let moved = width + self.state.letter_space + if length == 1 && code == 32 { self.state.word_space } else { 0.0 };
            let onto_page = self.text.then(&self.state.ctm);
            let (below, above) = (self.state.rise - DESCENT * size, self.state.rise + ASCENT * size);
            let end = width * stretch;
            letters.push(Letter {
                element,
                start,
                length,
                origin: onto_page.apply(0.0, self.state.rise),
                corners: [onto_page.apply(0.0, below), onto_page.apply(0.0, above), onto_page.apply(end, above), onto_page.apply(end, below)],
                advance: if size != 0.0 { moved * 1000.0 / size } else { f64::NAN },
            });
            self.text = Matrix([1.0, 0.0, 0.0, 1.0, moved * stretch, 0.0]).then(&self.text);
        }
        Ok(())
    }

    /// Take one instruction. `names` are the names of the stream it stands in.
    pub fn step(&mut self, document: &Document, names: &Names, fonts: &mut Fonts, operation: &Operation) -> Step {
        let operands = operation.operands.as_slice();
        let operator = operation.operator.as_str();
        match operator {
            "q" => self.stack.push(self.state.clone()),
            "Q" => {
                if let Some(state) = self.stack.pop() {
                    self.state = state;
                }
            }
            "cm" => {
                if let Some(matrix) = matrix_of(operands) {
                    self.state.ctm = matrix.then(&self.state.ctm);
                }
            }
            "w" => self.state.line_width = Self::value(operands, 0),
            "gs" => {
                let settings = operands.first().and_then(|name| name.as_name().ok()).and_then(|name| names.find(document, b"ExtGState", name)).and_then(|(_, settings)| settings.as_dict().ok());
                if let Some(settings) = settings {
                    if let Some(width) = settings.get(b"LW").ok().and_then(number) {
                        self.state.line_width = width;
                    }
                    if let Ok(Object::Array(font)) = settings.get(b"Font") {
                        if let (Some(entry), Some(size)) = (font.first(), font.get(1).and_then(number)) {
                            if let Ok((id, object)) = document.dereference(entry) {
                                self.state.font = Some(fonts.get(document, id, object));
                                self.state.size = size;
                            }
                        }
                    }
                }
            }

            // Colours: only whether a pattern is set matters here.
            "g" | "rg" | "k" | "sc" | "cs" => self.state.fill_pattern = None,
            "G" | "RG" | "K" | "SC" | "CS" => self.state.stroke_pattern = None,
            "scn" => self.state.fill_pattern = operands.last().and_then(|last| last.as_name().ok()).map(<[u8]>::to_vec),
            "SCN" => self.state.stroke_pattern = operands.last().and_then(|last| last.as_name().ok()).map(<[u8]>::to_vec),

            // Paths.
            "m" | "l" => {
                self.point(operands, 0);
                return Step::Path;
            }
            "c" => {
                self.point(operands, 0);
                self.point(operands, 2);
                self.point(operands, 4);
                return Step::Path;
            }
            "v" | "y" => {
                self.point(operands, 0);
                self.point(operands, 2);
                return Step::Path;
            }
            "re" => {
                let (x, y, width, height) = (Self::value(operands, 0), Self::value(operands, 1), Self::value(operands, 2), Self::value(operands, 3));
                for (x, y) in [(x, y), (x + width, y), (x + width, y + height), (x, y + height)] {
                    let point = self.state.ctm.apply(x, y);
                    self.path.push(point);
                }
                return Step::Path;
            }
            "h" => return Step::Path,
            "W" | "W*" => {
                self.clip_pending = true;
                return Step::Path;
            }
            "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" | "n" => {
                let strokes = STROKES.contains(&operator);
                let fills = FILLS.contains(&operator);
                let mut bounds = (!self.path.is_empty()).then(|| around(&self.path));
                if let (Some(bounds), true) = (&mut bounds, strokes) {
                    // A line reaches half its width beyond the path it follows.
                    let [a, b, c, d, _, _] = self.state.ctm.0;
                    let reach = self.state.line_width.abs() / 2.0 * (a * d - b * c).abs().sqrt();
                    *bounds = Rect { x0: bounds.x0 - reach, y0: bounds.y0 - reach, x1: bounds.x1 + reach, y1: bounds.y1 + reach };
                }
                let tiled = (fills && self.tiled(document, names, &self.state.fill_pattern)) || (strokes && self.tiled(document, names, &self.state.stroke_pattern));
                let clips = std::mem::take(&mut self.clip_pending);
                self.path.clear();
                return Step::Paint { bounds, paints: strokes || fills, clips, tiled };
            }

            // Text.
            "BT" => {
                self.text = IDENTITY;
                self.line = IDENTITY;
            }
            "Tc" => self.state.letter_space = Self::value(operands, 0),
            "Tw" => self.state.word_space = Self::value(operands, 0),
            "Tz" => self.state.stretch = Self::value(operands, 0) / 100.0,
            "TL" => self.state.leading = Self::value(operands, 0),
            "Ts" => self.state.rise = Self::value(operands, 0),
            "Tf" => {
                self.state.size = Self::value(operands, 1);
                self.state.font = operands.first().and_then(|name| name.as_name().ok()).and_then(|name| names.find(document, b"Font", name)).map(|(id, object)| fonts.get(document, id, object));
            }
            "Td" => self.move_line(Self::value(operands, 0), Self::value(operands, 1)),
            "TD" => {
                self.state.leading = -Self::value(operands, 1);
                self.move_line(Self::value(operands, 0), Self::value(operands, 1));
            }
            "Tm" => {
                if let Some(matrix) = matrix_of(operands) {
                    self.line = matrix;
                    self.text = matrix;
                }
            }
            "T*" => self.move_line(0.0, -self.state.leading),
            "Tj" | "'" | "\"" => {
                let string = match operator {
                    "\"" => {
                        self.state.word_space = Self::value(operands, 0);
                        self.state.letter_space = Self::value(operands, 1);
                        operands.get(2)
                    }
                    _ => operands.first(),
                };
                if operator != "Tj" {
                    self.move_line(0.0, -self.state.leading);
                }
                let mut letters = Vec::new();
                if let Some(Object::String(bytes, _)) = string {
                    if let Err(reason) = self.show(bytes, 0, &mut letters) {
                        return Step::Unsure(reason);
                    }
                }
                return Step::Text(letters);
            }
            "TJ" => {
                let mut letters = Vec::new();
                if let Some(Object::Array(parts)) = operands.first() {
                    for (element, part) in parts.iter().enumerate() {
                        match part {
                            Object::String(bytes, _) => {
                                if let Err(reason) = self.show(bytes, element, &mut letters) {
                                    return Step::Unsure(reason);
                                }
                            }
                            other => {
                                if let Some(moved) = number(other) {
                                    let by = -moved / 1000.0 * self.state.size * self.state.stretch;
                                    self.text = Matrix([1.0, 0.0, 0.0, 1.0, by, 0.0]).then(&self.text);
                                }
                            }
                        }
                    }
                }
                return Step::Text(letters);
            }

            "Do" => return Step::Named,
            "BI" => return Step::Inline,
            "sh" => return Step::Shading,
            "BMC" | "BDC" => return Step::MarkBegin,
            "EMC" => return Step::MarkEnd,
            _ => {}
        }
        Step::Plain
    }
}

// --------------------------------------------------------------------------- going through a page

/// Forms may draw forms; no deeper than this.
pub const DEEPEST: usize = 12;

/// Is told what a page draws, while its instructions are gone through - those of the page and
/// those of every form it draws.
pub trait Visitor {
    /// Letters, and the font they are in; their places are those of the page.
    fn letters(&mut self, _font: &Font, _letters: &[Letter]) {}

    /// A picture: its object, and the transformation that takes a square of side 1 to its place.
    fn picture(&mut self, _id: ObjectId, _picture: &Stream, _placed: &Matrix) {}

    /// Whether to go on into what a page shows without drawing it by name: the drawings that
    /// areas are filled with (patterns), the drawings that say how far something shows through
    /// (soft masks), and what the notes on a page look like. Someone who reads the text of a
    /// page does not want these; someone who looks for every picture of a document does.
    fn everywhere(&self) -> bool {
        false
    }
}

/// The transformation of a form or a pattern: what its entry `Matrix` says, or none.
fn own_matrix(document: &Document, entries: &Dictionary) -> Matrix {
    entries.get(b"Matrix").ok().and_then(|matrix| numbers_of(document, matrix)).and_then(|matrix| matrix_of_numbers(&matrix)).unwrap_or(IDENTITY)
}

/// Go through instructions. `start` is the state they begin with.
pub fn walk(document: &Document, names: &Names, bytes: &[u8], start: State, fonts: &mut Fonts, depth: usize, visitor: &mut dyn Visitor) {
    let Some(operations) = read(bytes) else { return };
    // The coordinates these instructions start in: the ones a pattern is laid out in.
    let base = start.ctm.clone();
    let mut machine = Machine::new(start);
    // Patterns and soft masks that were gone into already: once each is enough.
    let mut entered: Vec<ObjectId> = Vec::new();
    for operation in &operations {
        match machine.step(document, names, fonts, operation) {
            Step::Text(letters) => {
                if let (Some(font), false) = (machine.font(), letters.is_empty()) {
                    visitor.letters(font, &letters);
                }
            }
            Step::Named => {
                let named = operation.operands.first().and_then(|name| name.as_name().ok()).and_then(|name| names.find(document, b"XObject", name));
                let Some((id, Object::Stream(stream))) = named else { continue };
                match stream.dict.get(b"Subtype").and_then(Object::as_name) {
                    Ok(b"Image") => {
                        if let Some(id) = id {
                            visitor.picture(id, stream, &machine.state.ctm);
                        }
                    }
                    Ok(b"Form") if depth < DEEPEST => {
                        let Some(inner) = plain(stream) else { continue };
                        let mut state = machine.state.clone();
                        state.ctm = own_matrix(document, &stream.dict).then(&state.ctm);
                        let inner_names = Names::of_form(document, stream).unwrap_or_else(|| names.clone());
                        walk(document, &inner_names, &inner, state, fonts, depth + 1, visitor);
                    }
                    _ => {}
                }
            }
            Step::Plain if depth < DEEPEST && visitor.everywhere() => {
                let Some(name) = operation.operands.last().and_then(|name| name.as_name().ok()) else { continue };
                match operation.operator.as_str() {
                    // A pattern that is a drawing of its own: it is laid out in the coordinates
                    // these instructions started in, whatever was changed since.
                    "scn" | "SCN" => {
                        let Some((Some(id), Object::Stream(pattern))) = names.find(document, b"Pattern", name) else { continue };
                        if entered.contains(&id) {
                            continue;
                        }
                        entered.push(id);
                        let Some(inner) = plain(pattern) else { continue };
                        let state = State::new(own_matrix(document, &pattern.dict).then(&base));
                        let inner_names = Names::of_form(document, pattern).unwrap_or_else(|| names.clone());
                        walk(document, &inner_names, &inner, state, fonts, depth + 1, visitor);
                    }
                    // Settings that bring a soft mask: a form, drawn where the settings are made.
                    "gs" => {
                        let Some((_, Object::Dictionary(settings))) = names.find(document, b"ExtGState", name) else { continue };
                        let Some((_, Object::Dictionary(mask))) = settings.get(b"SMask").ok().and_then(|mask| document.dereference(mask).ok()) else { continue };
                        let Some((Some(id), Object::Stream(group))) = mask.get(b"G").ok().and_then(|group| document.dereference(group).ok()) else { continue };
                        if entered.contains(&id) {
                            continue;
                        }
                        entered.push(id);
                        let Some(inner) = plain(group) else { continue };
                        let state = State::new(own_matrix(document, &group.dict).then(&machine.state.ctm));
                        let inner_names = Names::of_form(document, group).unwrap_or_else(|| names.clone());
                        walk(document, &inner_names, &inner, state, fonts, depth + 1, visitor);
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
}

/// Go through everything a page shows: what it draws itself and - for a visitor that looks
/// everywhere - what its notes look like.
pub fn walk_page(document: &Document, page: ObjectId, fonts: &mut Fonts, visitor: &mut dyn Visitor) {
    let names = Names::of_page(document, page);
    if let Some(bytes) = page_bytes(document, page) {
        walk(document, &names, &bytes, State::new(IDENTITY), fonts, 0, visitor);
    }
    if !visitor.everywhere() {
        return;
    }
    let Some(notes) = document.get_dictionary(page).ok().and_then(|entries| entries.get(b"Annots").ok()).and_then(|list| document.dereference(list).ok()).and_then(|(_, list)| list.as_array().ok()) else {
        return;
    };
    for note in notes {
        let Some((_, Object::Dictionary(note))) = document.dereference(note).ok() else { continue };
        // Notes that are hidden, or not shown on a screen.
        if note.get(b"F").and_then(Object::as_i64).is_ok_and(|flags| flags & (2 | 32) != 0) {
            continue;
        }
        let Some((_, Object::Dictionary(looks))) = note.get(b"AP").ok().and_then(|looks| document.dereference(looks).ok()) else { continue };
        // The normal look is a form, or one form for each state the note can be in.
        let look = match looks.get(b"N").ok().and_then(|look| document.dereference(look).ok()) {
            Some((_, Object::Stream(look))) => look,
            Some((_, Object::Dictionary(states))) => {
                let state = note.get(b"AS").and_then(Object::as_name).ok().and_then(|state| states.get(state).ok()).and_then(|look| document.dereference(look).ok());
                let Some((_, Object::Stream(look))) = state else { continue };
                look
            }
            _ => continue,
        };
        let Some(place) = note.get(b"Rect").ok().and_then(|rect| numbers_of(document, rect)).filter(|rect| rect.len() >= 4) else { continue };
        let place = around(&[(place[0], place[1]), (place[2], place[3])]);
        let (own, Some(frame)) = form_frame(document, look) else { continue };
        // The box of the form, as the form turns it, is laid onto the rectangle of the note.
        let turned = around(&quad_of(&frame, &own));
        let (wide, high) = (turned.x1 - turned.x0, turned.y1 - turned.y0);
        if wide <= 0.0 || high <= 0.0 {
            continue;
        }
        let (across, down) = ((place.x1 - place.x0) / wide, (place.y1 - place.y0) / high);
        let onto = Matrix([across, 0.0, 0.0, down, place.x0 - across * turned.x0, place.y0 - down * turned.y0]);
        let Some(inner) = plain(look) else { continue };
        let inner_names = Names::of_form(document, look).unwrap_or_else(|| names.clone());
        walk(document, &inner_names, &inner, State::new(own.then(&onto)), fonts, 1, visitor);
    }
}

/// The matrix six numbers stand for.
pub fn matrix_of_numbers(numbers: &[f64]) -> Option<Matrix> {
    (numbers.len() >= 6).then(|| Matrix([numbers[0], numbers[1], numbers[2], numbers[3], numbers[4], numbers[5]]))
}

/// The transformation a form applies to what it draws, and the box it draws in.
pub fn form_frame(document: &Document, form: &Stream) -> (Matrix, Option<Rect>) {
    let own = own_matrix(document, &form.dict);
    let frame = form.dict.get(b"BBox").ok().and_then(|frame| numbers_of(document, frame)).filter(|frame| frame.len() >= 4).map(|frame| Rect::new(frame[0], frame[1], frame[2], frame[3]));
    (own, frame)
}

#[cfg(test)]
mod tests {
    use paperloom_core::lopdf::dictionary;

    use super::*;

    fn operations(text: &str) -> Vec<Operation> {
        read(text.as_bytes()).unwrap()
    }

    /// A document with one font of the kind every reader brings, under the name F1.
    fn with_helvetica() -> (Document, Names) {
        let mut document = Document::with_version("1.7");
        let font = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" });
        (document, Names::new(dictionary! { "Font" => dictionary! { "F1" => font } }))
    }

    fn letters_of(document: &Document, names: &Names, text: &str) -> Vec<Letter> {
        let mut machine = Machine::new(State::new(IDENTITY));
        let mut fonts = Fonts::default();
        let mut letters = Vec::new();
        for operation in operations(text) {
            if let Step::Text(shown) = machine.step(document, names, &mut fonts, &operation) {
                letters.extend(shown);
            }
        }
        letters
    }

    #[test]
    fn letters_land_where_the_widths_of_the_font_put_them() {
        let (document, names) = with_helvetica();
        // "Hi" at size 10 from (100, 700): H is 722 wide, i 222.
        let letters = letters_of(&document, &names, "BT /F1 10 Tf 100 700 Td (Hi) Tj ET");
        assert_eq!(letters.len(), 2);
        let close = |value: f64, wanted: f64| (value - wanted).abs() < 1e-9;
        assert!(close(letters[0].corners[0].0, 100.0) && close(letters[0].corners[2].0, 107.22));
        assert!(close(letters[1].corners[0].0, 107.22) && close(letters[1].corners[2].0, 109.44));
        assert!(close(letters[0].corners[0].1, 697.5) && close(letters[0].corners[1].1, 709.5));
        assert!(close(letters[0].advance, 722.0) && close(letters[1].advance, 222.0));
        assert_eq!((letters[1].start, letters[1].length, letters[1].element), (1, 1, 0));
    }

    #[test]
    fn spacing_stretch_and_moves_between_strings_are_followed() {
        let (document, names) = with_helvetica();
        // Two points between letters, five more after a space, everything at twice the width;
        // the list moves back by 1000 thousandths of the size before its second string.
        let letters = letters_of(&document, &names, "BT /F1 10 Tf 2 Tc 5 Tw 200 Tz 1 0 0 1 50 50 Tm [(a b) 1000 (c)] TJ ET");
        let starts: Vec<f64> = letters.iter().map(|letter| letter.corners[0].0).collect();
        // a: 5.56 + 2 = 7.56, doubled 15.12; the space: 2.78 + 2 + 5 = 9.78, doubled 19.56; b as a.
        let wanted = [50.0, 65.12, 84.68, 99.8 - 20.0];
        for (start, wanted) in starts.iter().zip(wanted) {
            assert!((start - wanted).abs() < 1e-9, "{starts:?}");
        }
        assert_eq!(letters[3].element, 2);
        // What a letter moves the text on by counts its spacing, in thousandths of the size.
        assert!((letters[1].advance - 978.0).abs() < 1e-9);
    }

    #[test]
    fn transformations_stack_and_reach_the_letters() {
        let (document, names) = with_helvetica();
        let letters = letters_of(&document, &names, "q 2 0 0 2 10 20 cm BT /F1 10 Tf 5 5 Td (i) Tj ET Q BT /F1 10 Tf (i) Tj ET");
        assert!((letters[0].corners[0].0 - 20.0).abs() < 1e-9 && (letters[0].corners[2].0 - 24.44).abs() < 1e-9);
        assert!((letters[0].corners[0].1 - 25.0).abs() < 1e-9);
        assert!((letters[1].corners[0].0).abs() < 1e-9, "after Q the transformation is gone");
    }

    #[test]
    fn next_line_instructions_move_down_by_the_leading() {
        let (document, names) = with_helvetica();
        let letters = letters_of(&document, &names, "BT /F1 10 Tf 12 TL 0 100 Td (a) Tj T* (b) Tj (c) ' 1 2 (d) \" 0 -30 TD (e) Tj T* (f) Tj ET");
        let baselines: Vec<f64> = letters.iter().map(|letter| letter.corners[0].1 + 2.5).collect();
        let wanted = [100.0, 88.0, 76.0, 64.0, 34.0, 4.0];
        for (baseline, wanted) in baselines.iter().zip(wanted) {
            assert!((baseline - wanted).abs() < 1e-9, "{baselines:?}");
        }
    }

    #[test]
    fn a_font_made_of_others_is_read_with_its_own_widths() {
        let mut document = Document::with_version("1.7");
        let descendant = document.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "CIDFontType2", "DW" => 500,
            "W" => vec![Object::Integer(3), Object::Array(vec![Object::Integer(250), Object::Integer(750)]), Object::Integer(10), Object::Integer(12), Object::Integer(900)],
        });
        let font = dictionary! { "Type" => "Font", "Subtype" => "Type0", "Encoding" => "Identity-H", "DescendantFonts" => vec![Object::Reference(descendant)] };
        let read = Font::of(&document, &font);
        assert!(read.measurable);
        assert_eq!(read.codes(&[0, 3, 0, 4, 0, 11, 1, 0]), vec![(0, 2, 3), (2, 2, 4), (4, 2, 11), (6, 2, 256)]);
        let widths: Vec<f64> = [3, 4, 11, 256].iter().map(|code| read.width(*code)).collect();
        for (width, wanted) in widths.iter().zip([0.25, 0.75, 0.9, 0.5]) {
            assert!((width - wanted).abs() < 1e-9, "{widths:?}");
        }
        // A table that is not in the file cannot be followed.
        let named = dictionary! { "Type" => "Font", "Subtype" => "Type0", "Encoding" => "UniJIS-UCS2-H", "DescendantFonts" => vec![Object::Reference(descendant)] };
        assert!(!Font::of(&document, &named).measurable);
    }

    #[test]
    fn a_table_of_code_lengths_is_read() {
        let table = b"/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n1 begincodespacerange <00> <80> endcodespacerange\n1 begincodespacerange <8140> <9FFC> endcodespacerange\n2 begincidrange <20> <7E> 1 <8140> <817E> 633 endcidrange\n1 begincidchar <80> 97 endcidchar endcmap";
        let (coding, numbers) = read_table(table).unwrap();
        assert_eq!(coding, Coding::Ranges(vec![(1, 0x00, 0x80), (2, 0x8140, 0x9FFC)]));
        assert_eq!(numbers, Numbers::Ranges(vec![(0x20, 0x7E, 1), (0x8140, 0x817E, 633), (0x80, 0x80, 97)]));
        let font = Font { coding, widths: Widths::Numbered { default: 1000.0, widths: HashMap::from([(1, 300.0), (634, 800.0)]), numbers }, unit: 0.001, measurable: true, runs_down: Some(false), look: Look::default() };
        assert_eq!(font.codes(&[0x20, 0x81, 0x41, 0x41]), vec![(0, 1, 0x20), (1, 2, 0x8141), (3, 1, 0x41)]);
        for (code, wanted) in [(0x20, 0.3), (0x8141, 0.8), (0x41, 1.0)] {
            assert!((font.width(code) - wanted).abs() < 1e-9);
        }
        assert!(read_table(b"/Identity-H usecmap 1 begincodespacerange <00> <FF> endcodespacerange").is_none());
    }

    #[test]
    fn fonts_that_are_used_without_their_widths() {
        let document = Document::with_version("1.7");
        for (name, code, wanted) in [("Helvetica-Bold", b'A', 0.722), ("ABCDEF+ArialMT", b'A', 0.667), ("Times-Italic", b'A', 0.611), ("CourierNewPS-BoldMT", b'A', 0.6), ("TimesNewRomanPSMT", b'a', 0.444)] {
            let font = Font::of(&document, &dictionary! { "Type" => "Font", "Subtype" => "TrueType", "BaseFont" => name });
            assert!(font.measurable, "{name}");
            assert!((font.width(u32::from(code)) - wanted).abs() < 1e-9, "{name}");
        }
        // The two fonts of signs every reader brings: alpha in the one, a pair of scissors in the other.
        let symbol = Font::of(&document, &dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Symbol" });
        assert!(symbol.measurable && (symbol.width(u32::from(b'a')) - 0.631).abs() < 1e-9);
        let signs = Font::of(&document, &dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "ZapfDingbats" });
        assert!(signs.measurable && (signs.width(0x21) - 0.974).abs() < 1e-9);
        assert!(!Font::of(&document, &dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Wingdings" }).measurable);
        let listed = Font::of(&document, &dictionary! { "Type" => "Font", "Subtype" => "TrueType", "BaseFont" => "Anything", "FirstChar" => 65, "Widths" => vec![Object::Integer(600), Object::Integer(700)] });
        assert!((listed.width(65) - 0.6).abs() < 1e-9 && (listed.width(66) - 0.7).abs() < 1e-9 && listed.width(67) == 0.0);
    }

    #[test]
    fn the_look_of_a_font_is_what_its_name_and_description_say() {
        let mut document = Document::with_version("1.7");
        let look = |document: &Document, font: Dictionary| Font::of(document, &font).look;
        let plain = look(&document, dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
        assert_eq!(plain, Look { name: "Helvetica".to_string(), ..Look::default() });
        let named = look(&document, dictionary! { "Type" => "Font", "Subtype" => "TrueType", "BaseFont" => "ABCDEF+TimesNewRomanPS-BoldItalicMT" });
        assert!(named.bold && named.italic && named.serif && !named.fixed && named.name == "TimesNewRomanPS-BoldItalicMT");
        // A font that says it by its description alone: fixed pitch, serif, weight 700.
        let descriptor = document.add_object(dictionary! { "Type" => "FontDescriptor", "Flags" => 3, "FontWeight" => 700 });
        let descendant = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "CIDFontType2", "FontDescriptor" => descriptor });
        let described = look(&document, dictionary! { "Type" => "Font", "Subtype" => "Type0", "BaseFont" => "XYZABC+Plain", "Encoding" => "Identity-H", "DescendantFonts" => vec![Object::Reference(descendant)] });
        assert!(described.bold && described.serif && described.fixed && !described.italic);
    }

    #[test]
    fn text_without_a_known_font_is_not_guessed_at() {
        let (document, names) = with_helvetica();
        let mut machine = Machine::new(State::new(IDENTITY));
        let mut fonts = Fonts::default();
        let steps: Vec<Step> = operations("BT (no font) Tj /F9 10 Tf (unknown) Tj ET").iter().map(|operation| machine.step(&document, &names, &mut fonts, operation)).collect();
        assert!(matches!(steps[1], Step::Unsure(_)) && matches!(steps[3], Step::Unsure(_)));
    }

    #[test]
    fn paths_know_what_they_cover() {
        let (document, names) = with_helvetica();
        let mut machine = Machine::new(State::new(IDENTITY));
        let mut fonts = Fonts::default();
        let mut paints = Vec::new();
        for operation in operations("q 1 0 0 1 100 100 cm 0 0 50 20 re f Q 4 w 10 10 m 30 10 l S 0 0 5 5 re W n") {
            if let Step::Paint { bounds, paints: painted, clips, .. } = machine.step(&document, &names, &mut fonts, &operation) {
                paints.push((bounds.unwrap(), painted, clips));
            }
        }
        assert_eq!(paints[0], (Rect { x0: 100.0, y0: 100.0, x1: 150.0, y1: 120.0 }, true, false));
        assert_eq!(paints[1], (Rect { x0: 8.0, y0: 8.0, x1: 32.0, y1: 12.0 }, true, false), "a line reaches half its width beyond its path");
        assert_eq!(paints[2], (Rect { x0: 0.0, y0: 0.0, x1: 5.0, y1: 5.0 }, false, true));
    }

    /// Notes where a walk met pictures, and how large it met them.
    struct Seen {
        everywhere: bool,
        pictures: Vec<(ObjectId, f64, f64)>,
    }

    impl Visitor for Seen {
        fn picture(&mut self, id: ObjectId, _picture: &Stream, placed: &Matrix) {
            let [a, b, c, d, _, _] = placed.0;
            self.pictures.push((id, a.hypot(b), c.hypot(d)));
        }

        fn everywhere(&self) -> bool {
            self.everywhere
        }
    }

    #[test]
    fn pictures_are_found_in_patterns_soft_masks_and_notes_by_who_looks_everywhere() {
        let mut document = Document::with_version("1.7");
        let picture = |document: &mut Document| document.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 8, "Height" => 8 }, vec![0u8; 64]).with_compression(false));
        let (drawn, tiled, masking, stamped) = (picture(&mut document), picture(&mut document), picture(&mut document), picture(&mut document));

        // A pattern of its own: laid out twice as large as its coordinates say, in the
        // coordinates the page starts with - whatever the page changed before it uses it.
        let pattern = document.add_object(
            Stream::new(
                dictionary! {
                    "Type" => "Pattern", "PatternType" => 1, "PaintType" => 1, "TilingType" => 1,
                    "BBox" => vec![0.into(), 0.into(), 30.into(), 30.into()], "XStep" => 30, "YStep" => 30,
                    "Matrix" => vec![2.into(), 0.into(), 0.into(), 2.into(), 0.into(), 0.into()],
                    "Resources" => dictionary! { "XObject" => dictionary! { "Tile" => tiled } },
                },
                b"q 30 0 0 30 0 0 cm /Tile Do Q".to_vec(),
            )
            .with_compression(false),
        );
        // A soft mask: a form that is drawn where the settings that bring it are made.
        let group = document.add_object(
            Stream::new(
                dictionary! {
                    "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 100.into(), 100.into()],
                    "Resources" => dictionary! { "XObject" => dictionary! { "Shade" => masking } },
                },
                b"q 10 0 0 10 0 0 cm /Shade Do Q".to_vec(),
            )
            .with_compression(false),
        );
        let settings = document.add_object(dictionary! { "Type" => "ExtGState", "SMask" => dictionary! { "Type" => "Mask", "S" => "Luminosity", "G" => group } });
        // A note whose look is a form of 10 by 10 that is laid onto a rectangle of 200 by 100.
        let look = document.add_object(
            Stream::new(
                dictionary! {
                    "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 10.into(), 10.into()],
                    "Resources" => dictionary! { "XObject" => dictionary! { "Stamp" => stamped } },
                },
                b"q 10 0 0 10 0 0 cm /Stamp Do Q".to_vec(),
            )
            .with_compression(false),
        );
        let note = document.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Stamp",
            "Rect" => vec![100.into(), 100.into(), 300.into(), 200.into()],
            "AP" => dictionary! { "N" => look },
        });
        let hidden = document.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Stamp", "F" => 2,
            "Rect" => vec![0.into(), 0.into(), 900.into(), 900.into()],
            "AP" => dictionary! { "N" => look },
        });
        let content = document.add_object(
            Stream::new(dictionary! {}, b"q 3 0 0 3 0 0 cm q 50 0 0 40 0 0 cm /Direct Do Q /Pattern cs /Tiles scn 0 0 10 10 re f /Soft gs 0 0 5 5 re f /Tiles scn /Soft gs Q".to_vec()).with_compression(false),
        );
        let tree = document.new_object_id();
        let page = document.add_object(dictionary! {
            "Type" => "Page", "Parent" => tree, "MediaBox" => vec![0.into(), 0.into(), 600.into(), 800.into()], "Contents" => content,
            "Annots" => vec![Object::Reference(note), Object::Reference(hidden)],
            "Resources" => dictionary! {
                "XObject" => dictionary! { "Direct" => drawn },
                "Pattern" => dictionary! { "Tiles" => pattern },
                "ExtGState" => dictionary! { "Soft" => settings },
            },
        });
        document.objects.insert(tree, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![Object::Reference(page)] }));

        // Who reads what a page draws meets the one picture that is drawn by name.
        let mut seen = Seen { everywhere: false, pictures: Vec::new() };
        walk_page(&document, page, &mut Fonts::default(), &mut seen);
        assert_eq!(seen.pictures, vec![(drawn, 150.0, 120.0)]);

        // Who looks everywhere meets all four, each once, and each as large as it shows.
        let mut seen = Seen { everywhere: true, pictures: Vec::new() };
        walk_page(&document, page, &mut Fonts::default(), &mut seen);
        assert_eq!(
            seen.pictures,
            vec![
                (drawn, 150.0, 120.0),
                // 30 units of a pattern that is laid out at twice its size, not at six times.
                (tiled, 60.0, 60.0),
                // 10 units of a form that is drawn where everything is three times as large.
                (masking, 30.0, 30.0),
                // 10 units of a look that is stretched to 200 by 100.
                (stamped, 200.0, 100.0),
            ]
        );
    }

    #[test]
    fn how_much_of_a_box_lies_in_a_rectangle() {
        let square: Quad = [(0.0, 0.0), (0.0, 10.0), (10.0, 10.0), (10.0, 0.0)];
        let close = |value: f64, wanted: f64| (value - wanted).abs() < 1e-9;
        assert!(close(share_inside(&square, &Rect { x0: 5.0, y0: -5.0, x1: 50.0, y1: 50.0 }), 0.5));
        assert!(close(share_inside(&square, &Rect { x0: 0.0, y0: 0.0, x1: 10.0, y1: 10.0 }), 1.0));
        assert!(close(share_inside(&square, &Rect { x0: 20.0, y0: 0.0, x1: 30.0, y1: 10.0 }), 0.0));
        // A box that stands on a corner: the lower half of a diamond.
        let diamond: Quad = [(0.0, 5.0), (5.0, 10.0), (10.0, 5.0), (5.0, 0.0)];
        assert!(close(share_inside(&diamond, &Rect { x0: -1.0, y0: -1.0, x1: 11.0, y1: 5.0 }), 0.5));
        assert_eq!(share_inside(&[(0.0, 0.0), (1.0, 0.0), (2.0, 0.0), (3.0, 0.0)], &Rect { x0: 0.0, y0: 0.0, x1: 10.0, y1: 10.0 }), 0.0);
        let turned = inverse(&Matrix([0.0, 2.0, -2.0, 0.0, 30.0, 40.0])).unwrap().apply(30.0, 42.0);
        assert!(close(turned.0, 1.0) && close(turned.1, 0.0));
    }
}
