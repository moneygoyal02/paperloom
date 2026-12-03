//! TXT to PDF: a text file as pages.
//!
//! The text is cut into lines that fit between the margins and into pages that hold as many
//! lines as fit; a form feed in the file starts a new page. Latin text is drawn with the fonts
//! every PDF reader has built in; for any other character the job asks for a font file once the
//! text is known, as the tools of the editor do (`Tool::font_wanted`).

use std::collections::HashMap;

use paperloom_core::lopdf::{dictionary, text_string, Dictionary, Document, Object, ObjectId};
use paperloom_core::metrics::SPECIALS;
use paperloom_core::options::{opt_float, opt_str, Options};
use paperloom_core::pdf::{new_file_id, real};
use paperloom_core::session::{Context, Draft, Tool};
use paperloom_core::text::{ExtraFont, Face, Family, Fonts};
use paperloom_core::{stem, EngineError, InputFile, Outcome, Value};

use crate::letters::{Inked, Letters};
use crate::paint::{self, Names};

/// One millimetre in points.
const POINTS_PER_MM: f64 = 72.0 / 25.4;
/// A file becomes at most this many pages.
const MAX_PAGES: usize = 5000;
/// Where the first baseline of a page lies below the top margin, in font sizes.
const FIRST_BASELINE: f64 = 0.95;
/// A tab goes on to the next column that is a multiple of this.
const TAB: usize = 4;

/// A text file that was read and waits for the fonts its characters need.
struct Pending {
    name: String,
    text: String,
    letters: Letters,
}

pub struct TextToPdf {
    face: Face,
    size: f64,
    leading: f64,
    width: f64,
    height: f64,
    margin: f64,
    files: usize,
    pending: Option<Pending>,
}

impl TextToPdf {
    pub fn new(options: &Options) -> Outcome<Self> {
        let (short, long) = match opt_str(options, "pageSize", "a4", Some(&["a4", "letter", "legal", "a5", "a3"]), 20)?.as_str() {
            "a3" => (841.89, 1190.55),
            "a5" => (419.53, 595.28),
            "letter" => (612.0, 792.0),
            "legal" => (612.0, 1008.0),
            _ => (595.28, 841.89),
        };
        let landscape = opt_str(options, "orientation", "portrait", Some(&["portrait", "landscape"]), 20)? == "landscape";
        let (width, height) = if landscape { (long, short) } else { (short, long) };
        let margin = opt_float(options, "margin", 20.0, Some(5.0), Some(60.0))? * POINTS_PER_MM;
        let family = match opt_str(options, "font", "mono", Some(&["sans", "serif", "mono"]), 20)?.as_str() {
            "sans" => Family::Sans,
            "serif" => Family::Serif,
            _ => Family::Mono,
        };
        let size = opt_float(options, "fontSize", 11.0, Some(6.0), Some(36.0))?;
        let leading = size * opt_float(options, "lineHeight", 1.3, Some(1.0), Some(2.5))?;
        Ok(Self { face: Face { family, bold: false, italic: false }, size, leading, width, height, margin, files: 0, pending: None })
    }

    /// The pages of one file, each a list of lines.
    fn paginate(&self, name: &str, text: &str, fonts: &Fonts) -> Outcome<Vec<Vec<String>>> {
        let mut widths: HashMap<char, f64> = HashMap::new();
        let mut advance = |character: char| -> f64 {
            *widths.entry(character).or_insert_with(|| {
                let mut one = [0u8; 4];
                fonts.width(character.encode_utf8(&mut one), self.size)
            })
        };
        let limit = self.width - 2.0 * self.margin;
        let lines_per_page = (((self.height - 2.0 * self.margin) / self.leading).floor() as usize).max(1);
        let mut pages: Vec<Vec<String>> = vec![Vec::new()];
        for (number, section) in text.split('\u{c}').enumerate() {
            if number > 0 && pages.last().is_some_and(|page| !page.is_empty()) {
                pages.push(Vec::new());
            }
            for raw in section.split('\n') {
                for piece in wrap_line(&expand_tabs(raw), &mut advance, limit) {
                    if pages.last().is_some_and(|page| page.len() >= lines_per_page) {
                        pages.push(Vec::new());
                    }
                    if let Some(page) = pages.last_mut() {
                        page.push(piece);
                    }
                }
            }
            if pages.len() > MAX_PAGES {
                return Err(EngineError::new("LIMIT_EXCEEDED", format!("“{name}” would need more than 5,000 pages. Split the text file and try again.")));
            }
        }
        Ok(pages)
    }

    fn write(&self, cx: &mut Context, pending: Pending) -> Outcome<Draft> {
        let Pending { name, text, mut letters } = pending;
        letters.tell(cx);
        let (index, fonts) = letters.fonts(self.face).ok_or_else(|| EngineError::internal("the face of the text was not announced"))?;
        let pages = self.paginate(&name, &text, fonts)?;
        drop(text);

        let mut document = Document::with_version("1.7");
        let tree = document.new_object_id();
        let resources = document.new_object_id();
        let mut names = Names::own();
        let mut inked = Inked::default();
        let mut kids: Vec<ObjectId> = Vec::with_capacity(pages.len());
        let total = pages.len();
        let files = cx.expected.max(self.files) as f64;
        for (number, lines) in pages.iter().enumerate() {
            let mut drawing = String::new();
            for (row, line) in lines.iter().enumerate() {
                if line.trim().is_empty() {
                    continue;
                }
                let baseline = self.margin + self.size * FIRST_BASELINE + row as f64 * self.leading;
                drawing.push_str(&paint::text_line(&mut document, &mut names, fonts, inked.of(index), line, self.size, self.margin, self.height - baseline)?);
            }
            let mut page = dictionary! {
                "Type" => "Page",
                "Parent" => tree,
                "MediaBox" => vec![real(0.0), real(0.0), real(self.width), real(self.height)],
                "Resources" => resources,
            };
            if !drawing.is_empty() {
                let content = document.add_object(paint::stream(Dictionary::new(), format!("BT\n{drawing}ET").into_bytes()));
                page.set("Contents", content);
            }
            kids.push(document.add_object(page));
            if number % 20 == 0 {
                cx.progress((self.files as f64 - 1.0 + 0.9 * (number + 1) as f64 / total as f64) / files, &format!("Writing page {} of {total}", number + 1));
            }
        }
        document.objects.insert(resources, Object::Dictionary(names.into_resources()));
        document.objects.insert(
            tree,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => kids.iter().map(|&page| Object::Reference(page)).collect::<Vec<_>>(),
                "Count" => kids.len() as i64,
            }),
        );
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree });
        let details = document.add_object(dictionary! { "Title" => text_string(&stem(&name)) });
        document.trailer.set("Root", catalog);
        document.trailer.set("Info", details);
        document.trailer.set("ID", new_file_id(&mut cx.env));
        Ok(Draft::new(format!("{}.pdf", stem(&name)), document, total))
    }
}

/// The text of a file, whatever it is written in: UTF-8, UTF-16 (with or without its mark), or
/// the Western code page of Windows for anything else.
pub fn decode(data: &[u8]) -> String {
    let utf16 = |bytes: &[u8], big_endian: bool| -> String {
        let units = bytes.chunks_exact(2).map(|pair| if big_endian { u16::from_be_bytes([pair[0], pair[1]]) } else { u16::from_le_bytes([pair[0], pair[1]]) });
        char::decode_utf16(units).map(|unit| unit.unwrap_or('\u{FFFD}')).collect()
    };
    match data {
        [0xEF, 0xBB, 0xBF, rest @ ..] => return String::from_utf8_lossy(rest).into_owned(),
        [0xFF, 0xFE, rest @ ..] => return utf16(rest, false),
        [0xFE, 0xFF, rest @ ..] => return utf16(rest, true),
        _ => {}
    }
    if let Ok(text) = std::str::from_utf8(data) {
        return text.to_string();
    }
    // Text in which every other byte is nothing is UTF-16 without its mark.
    let head = &data[..data.len().min(2000)];
    if head.iter().filter(|byte| **byte == 0).count() > head.len() / 4 && data.len() % 2 == 0 {
        let units: Vec<u16> = data.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
        if let Ok(text) = String::from_utf16(&units) {
            return text;
        }
    }
    data.iter()
        .map(|&byte| match byte {
            0x80..=0x9F => SPECIALS.iter().find(|(_, code)| *code == byte).map_or('\u{FFFD}', |(character, _)| *character),
            other => char::from(other),
        })
        .collect()
}

/// Whether a file can be text at all. A document of another kind - a PDF, a picture, the
/// packed file of an office program - must not be printed as the letters its bytes happen to
/// be: that would be a result, and it would be worthless. An empty file is text, and is told
/// apart later.
pub fn is_text(data: &[u8]) -> bool {
    let head = &data[..data.len().min(4096)];
    if head[..head.len().min(1024)].windows(5).any(|window| window == b"%PDF-") {
        return false;
    }
    if matches!(head, [0xFF, 0xFE, ..] | [0xFE, 0xFF, ..]) {
        return true;
    }
    let zeros: Vec<usize> = head.iter().enumerate().filter(|(_, byte)| **byte == 0).map(|(position, _)| position).collect();
    if !zeros.is_empty() {
        // UTF-16 without its mark: every other byte is nothing, and always the same one of
        // the two. Anything else that holds such bytes is not text.
        let odd = zeros.iter().filter(|position| *position % 2 == 1).count();
        return zeros.len() > head.len() / 4 && data.len() % 2 == 0 && odd.max(zeros.len() - odd) * 10 >= zeros.len() * 9;
    }
    // Next to no characters that are instructions to a machine.
    let control = head.iter().filter(|byte| **byte < 9 || (**byte > 13 && **byte < 32)).count();
    control * 50 <= head.len()
}

/// The text as it is laid out: one kind of line break, and without the characters that are
/// instructions to a printer of long ago. Tabs, line breaks and form feeds stay.
fn cleaned(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n").chars().filter(|character| !matches!(*character as u32, 0x00..=0x08 | 0x0B | 0x0E..=0x1F | 0x7F)).collect()
}

/// Spaces instead of tabs: a tab goes on to the next column that is a multiple of four.
fn expand_tabs(line: &str) -> String {
    if !line.contains('\t') {
        return line.to_string();
    }
    let mut expanded = String::with_capacity(line.len() + 8);
    let mut column = 0;
    for character in line.chars() {
        if character == '\t' {
            let spaces = TAB - column % TAB;
            expanded.extend(std::iter::repeat_n(' ', spaces));
            column += spaces;
        } else {
            expanded.push(character);
            column += 1;
        }
    }
    expanded
}

/// A line cut into stretches of white space and of anything else, in turn.
fn tokens(line: &str) -> Vec<&str> {
    let mut tokens = Vec::new();
    let mut start = 0;
    let mut space: Option<bool> = None;
    for (position, character) in line.char_indices() {
        let is_space = character.is_whitespace();
        if space.is_some_and(|before| before != is_space) {
            tokens.push(&line[start..position]);
            start = position;
        }
        space = Some(is_space);
    }
    if start < line.len() {
        tokens.push(&line[start..]);
    }
    tokens
}

/// Cut one line of the file into lines of at most `limit` points. A line is broken at white
/// space; a word that is wider than a whole line is cut where the line ends.
fn wrap_line(line: &str, advance: &mut impl FnMut(char) -> f64, limit: f64) -> Vec<String> {
    if line.is_empty() {
        return vec![String::new()];
    }
    let mut wrapped: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut current_width = 0.0;
    for token in tokens(line) {
        let mut token = token.to_string();
        let mut token_width: f64 = token.chars().map(&mut *advance).sum();
        if current_width + token_width <= limit {
            current.push_str(&token);
            current_width += token_width;
            continue;
        }
        if token.chars().all(char::is_whitespace) {
            wrapped.push(std::mem::take(&mut current));
            current_width = 0.0;
            continue;
        }
        if !current.trim().is_empty() {
            wrapped.push(current.trim_end().to_string());
            current.clear();
        } else if !current.is_empty() {
            // White space at the start of a line stays with the word after it.
            token = format!("{current}{token}");
            token_width = token.chars().map(&mut *advance).sum();
            current.clear();
        }
        while token_width > limit && token.chars().count() > 1 {
            let mut so_far = 0.0;
            let mut cut = token.chars().count();
            for (position, character) in token.chars().enumerate() {
                let step = advance(character);
                if so_far + step > limit && position > 0 {
                    cut = position;
                    break;
                }
                so_far += step;
            }
            let rest: String = token.chars().skip(cut).collect();
            token.truncate(token.char_indices().nth(cut).map_or(token.len(), |(position, _)| position));
            wrapped.push(std::mem::replace(&mut token, rest));
            token_width = token.chars().map(&mut *advance).sum();
        }
        current = token;
        current_width = token_width;
    }
    wrapped.push(current);
    wrapped
}

impl Tool for TextToPdf {
    fn add(&mut self, _cx: &mut Context, input: InputFile) -> Outcome<()> {
        if !is_text(&input.bytes) {
            return Err(EngineError::new("UNSUPPORTED_FILE", format!("“{}” is not a plain text file.", input.name)).with("file", input.name.as_str()));
        }
        let text = cleaned(&decode(&input.bytes));
        drop(input.bytes);
        if text.trim().is_empty() {
            return Err(EngineError::new("EMPTY_FILE", format!("“{}” is empty, so there is nothing to convert.", input.name)).with("file", input.name.as_str()));
        }
        self.files += 1;
        // Every file brings its own characters, and gets the fonts for them.
        let mut letters = Letters::default();
        letters.add(self.face, &text);
        self.pending = Some(Pending { name: input.name, text, letters });
        Ok(())
    }

    fn font_wanted(&self) -> Option<(&'static str, String)> {
        self.pending.as_ref().and_then(|pending| pending.letters.wanted())
    }

    fn font(&mut self, font: Option<ExtraFont>) {
        if let Some(pending) = &mut self.pending {
            pending.letters.font(font);
        }
    }

    fn next(&mut self, cx: &mut Context) -> Outcome<Option<Draft>> {
        match self.pending.take() {
            Some(pending) => self.write(cx, pending).map(Some),
            None => Ok(None),
        }
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(EngineError::invalid("Add at least one text file."));
        }
        Ok(vec![("files".to_string(), Value::from(self.files))])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every character is ten points wide.
    fn wrapped(line: &str, limit: f64) -> Vec<String> {
        wrap_line(line, &mut |_| 10.0, limit)
    }

    #[test]
    fn lines_are_broken_at_white_space() {
        assert_eq!(wrapped("", 50.0), vec![""]);
        assert_eq!(wrapped("one two", 100.0), vec!["one two"]);
        assert_eq!(wrapped("one two three", 70.0), vec!["one two", "three"]);
        // The space a line is broken at goes; spaces at the start of the file's line stay.
        assert_eq!(wrapped("  one two", 60.0), vec!["  one", "two"]);
        assert_eq!(wrapped("aaaa bbbb", 40.0), vec!["aaaa", "bbbb"]);
    }

    #[test]
    fn a_word_wider_than_a_line_is_cut_where_the_line_ends() {
        assert_eq!(wrapped("abcdefghij", 40.0), vec!["abcd", "efgh", "ij"]);
        assert_eq!(wrapped("ab cdefghijk", 40.0), vec!["ab", "cdef", "ghij", "k"]);
        // A single character that is wider than the line still gets a line.
        assert_eq!(wrapped("abc", 5.0), vec!["a", "b", "c"]);
    }

    #[test]
    fn a_file_that_is_not_text_is_told_apart() {
        assert!(is_text(b"Meeting notes\n\tIndented\x0cNext page"));
        assert!(is_text("Кириллица and 日本語".as_bytes()));
        assert!(is_text(b"caf\xe9 na\xefve \x80"), "the Western code page of Windows");
        assert!(is_text(b""), "an empty file is told apart later, in other words");
        // UTF-16, with its mark and without.
        assert!(is_text(&[0xFF, 0xFE, b'a', 0, b'b', 0]));
        assert!(is_text(&[0xFE, 0xFF, 0, b'a', 0, b'b']));
        assert!(is_text(&[b'a', 0, b'b', 0, b'c', 0, b'd', 0]));
        assert!(is_text(&[0, b'a', 0, b'b', 0, b'c', 0, b'd']));
        // A PDF, a picture, a packed file, and bytes with nothing in between.
        assert!(!is_text(b"%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj"));
        assert!(!is_text(b"\n\n  %PDF-1.4 after some lines"));
        assert!(!is_text(&[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01]));
        assert!(!is_text(&[b'P', b'K', 3, 4, 20, 0, 0, 0, 8, 0, 1, 2, 3, 4, 5, 6]));
        assert!(!is_text(&[0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0, 4]));
        assert!(!is_text(&[1, 2, 3, 4, 5, 6, 7, 8, b'a', b'b']));
    }

    #[test]
    fn tabs_go_to_the_next_column_of_four() {
        assert_eq!(expand_tabs("a\tb"), "a   b");
        assert_eq!(expand_tabs("\tb"), "    b");
        assert_eq!(expand_tabs("abcd\tb"), "abcd    b");
        assert_eq!(expand_tabs("plain"), "plain");
    }

    #[test]
    fn text_is_read_whatever_it_is_written_in() {
        assert_eq!(decode("Grüße, 日本".as_bytes()), "Grüße, 日本");
        assert_eq!(decode(&[0xEF, 0xBB, 0xBF, b'a']), "a");
        // The Western code page of Windows: é, the euro sign, and a byte that is no character.
        assert_eq!(decode(&[b'C', b'a', b'f', 0xE9, b' ', 0x80, 0x81]), "Café €\u{FFFD}");
        let wide: Vec<u8> = "Wide".encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert_eq!(decode(&[&[0xFF, 0xFE][..], &wide].concat()), "Wide");
        // UTF-16 with a sound that UTF-8 cannot be: without its mark, by its many empty bytes.
        let unmarked: Vec<u8> = "Wide é".encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert_eq!(decode(&unmarked), "Wide é");
        let big: Vec<u8> = "Big".encode_utf16().flat_map(u16::to_be_bytes).collect();
        assert_eq!(decode(&[&[0xFE, 0xFF][..], &big].concat()), "Big");
    }

    #[test]
    fn instructions_to_old_printers_are_dropped() {
        assert_eq!(cleaned("a\r\nb\rc\u{7}d\u{c}e\tf"), "a\nb\ncd\u{c}e\tf");
    }

    fn tool(entries: &[(&str, Value)]) -> TextToPdf {
        let options: Vec<(String, Value)> = entries.iter().map(|(key, value)| (key.to_string(), value.clone())).collect();
        TextToPdf::new(&options).unwrap()
    }

    #[test]
    fn pages_hold_the_lines_that_fit_and_a_form_feed_starts_a_new_one() {
        // A4 with margins of 20 mm at 11 points and 1.3: 728.5 points for lines of 14.3.
        let tool = tool(&[]);
        let fonts = Fonts::new(tool.face);
        let text: String = (1..=60).map(|number| format!("line {number}\n")).collect();
        let pages = tool.paginate("a.txt", text.trim_end(), &fonts).unwrap();
        assert_eq!(pages.iter().map(Vec::len).collect::<Vec<_>>(), vec![50, 10]);
        let pages = tool.paginate("a.txt", "before\u{c}after", &fonts).unwrap();
        assert_eq!(pages, vec![vec!["before".to_string()], vec!["after".to_string()]]);
        // What stands before a form feed is a page, even when it is nothing: as before.
        assert_eq!(tool.paginate("a.txt", "\u{c}only", &fonts).unwrap().len(), 2);
    }

    #[test]
    fn options_follow_the_old_rules() {
        let landscape = tool(&[("pageSize", Value::from("letter")), ("orientation", Value::from("landscape")), ("margin", Value::Int(60))]);
        assert_eq!((landscape.width, landscape.height), (792.0, 612.0));
        assert!((landscape.margin - 60.0 * POINTS_PER_MM).abs() < 1e-9);
        assert_eq!(landscape.face.family, Family::Mono);
        for wrong in [("font", Value::from("comic")), ("margin", Value::Int(100)), ("fontSize", Value::Int(2))] {
            let options = vec![(wrong.0.to_string(), wrong.1)];
            assert_eq!(TextToPdf::new(&options).err().map(|error| error.code), Some("INVALID_OPTIONS"));
        }
    }
}
