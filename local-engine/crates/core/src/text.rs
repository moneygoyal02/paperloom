//! Text that is added to pages: which font draws which character, how wide a line is, and the
//! font objects a document needs for it.
//!
//! Latin text is drawn with the fonts every PDF reader has built in, so nothing is added to the
//! file for it. Any other character - Greek, Cyrillic, Chinese, Japanese, Korean - needs a font
//! that is put into the file. Such a font is prepared outside this crate, by the fonts module,
//! which cuts a font file down to the characters that are used; here it arrives as one block of
//! bytes (`ExtraFont::decode`).

use std::collections::BTreeMap;
use std::io::Write;

use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};

use crate::error::{EngineError, Outcome};
use crate::metrics;
use crate::options::{opt_bool, opt_str, Options};
use crate::pdf::real;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Family {
    Sans,
    Serif,
    Mono,
}

/// The look of the text: its family, and whether it is bold or slanted.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Face {
    pub family: Family,
    pub bold: bool,
    pub italic: bool,
}

impl Face {
    pub fn from_options(options: &Options) -> Outcome<Self> {
        let family = match opt_str(options, "font", "sans", Some(&["sans", "serif", "mono"]), 20)?.as_str() {
            "serif" => Family::Serif,
            "mono" => Family::Mono,
            _ => Family::Sans,
        };
        Ok(Self { family, bold: opt_bool(options, "bold", false), italic: opt_bool(options, "italic", false) })
    }

    /// The name of the built-in font.
    pub fn standard_font(&self) -> &'static str {
        match (self.family, self.bold, self.italic) {
            (Family::Sans, false, false) => "Helvetica",
            (Family::Sans, true, false) => "Helvetica-Bold",
            (Family::Sans, false, true) => "Helvetica-Oblique",
            (Family::Sans, true, true) => "Helvetica-BoldOblique",
            (Family::Serif, false, false) => "Times-Roman",
            (Family::Serif, true, false) => "Times-Bold",
            (Family::Serif, false, true) => "Times-Italic",
            (Family::Serif, true, true) => "Times-BoldItalic",
            (Family::Mono, false, false) => "Courier",
            (Family::Mono, true, false) => "Courier-Bold",
            (Family::Mono, false, true) => "Courier-Oblique",
            (Family::Mono, true, true) => "Courier-BoldOblique",
        }
    }

    /// The width of a character of the built-in font, in thousandths of the font size.
    fn standard_width(&self, code: u8) -> u16 {
        let table = match (self.family, self.bold, self.italic) {
            (Family::Mono, _, _) => return metrics::COURIER,
            (Family::Sans, false, _) => &metrics::HELVETICA,
            (Family::Sans, true, _) => &metrics::HELVETICA_BOLD,
            (Family::Serif, false, false) => &metrics::TIMES,
            (Family::Serif, true, false) => &metrics::TIMES_BOLD,
            (Family::Serif, false, true) => &metrics::TIMES_ITALIC,
            (Family::Serif, true, true) => &metrics::TIMES_BOLD_ITALIC,
        };
        code.checked_sub(metrics::FIRST_CODE).map_or(0, |index| table[index as usize])
    }

    /// The font files that are asked for, in this order, for characters the built-in font lacks:
    /// first a font of the same weight and slant for other alphabets, then one for Chinese,
    /// Japanese and Korean.
    pub fn companions(&self) -> [&'static str; 2] {
        let first = match (self.bold, self.italic) {
            (false, false) => "NotoSans-Regular",
            (true, false) => "NotoSans-Bold",
            (false, true) => "NotoSans-Italic",
            (true, true) => "NotoSans-BoldItalic",
        };
        [first, "DroidSansFallback"]
    }
}

/// The code of a character in WinAnsiEncoding, which the built-in fonts are used with.
pub fn win_ansi(character: char) -> Option<u8> {
    match character as u32 {
        0x20..=0x7E | 0xA0..=0xFF => Some(character as u32 as u8),
        _ => metrics::SPECIALS.iter().find(|(special, _)| *special == character).map(|(_, code)| *code),
    }
}

/// A font that goes into the file: a font file cut down to the characters that are used.
#[derive(Debug, Clone, PartialEq)]
pub struct ExtraFont {
    /// The PostScript name of the font, such as `NotoSans-Regular`.
    pub name: String,
    pub units_per_em: u16,
    pub ascent: i16,
    pub descent: i16,
    pub cap_height: i16,
    /// In tenths of a degree, negative for a font that leans to the right.
    pub italic_angle: i16,
    pub bounds: [i16; 4],
    pub fixed_pitch: bool,
    /// For each character its glyph in `program` and how far the glyph moves on, in font units.
    pub glyphs: BTreeMap<char, (u16, u16)>,
    /// The font file.
    pub program: Vec<u8>,
}

const FONT_MARK: &[u8; 4] = b"PLF1";

struct Cursor<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Cursor<'a> {
    fn take(&mut self, length: usize) -> Outcome<&'a [u8]> {
        let end = self.at.checked_add(length).filter(|end| *end <= self.bytes.len()).ok_or_else(|| EngineError::internal("a prepared font is cut off"))?;
        let part = &self.bytes[self.at..end];
        self.at = end;
        Ok(part)
    }

    fn u16(&mut self) -> Outcome<u16> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().map_err(EngineError::internal)?))
    }

    fn i16(&mut self) -> Outcome<i16> {
        Ok(self.u16()? as i16)
    }

    fn u32(&mut self) -> Outcome<u32> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().map_err(EngineError::internal)?))
    }
}

impl ExtraFont {
    /// Read a font as the fonts module hands it over (`paperloom_fonts::prepare`).
    pub fn decode(bytes: &[u8]) -> Outcome<Self> {
        let mut cursor = Cursor { bytes, at: 0 };
        if cursor.take(4)? != FONT_MARK {
            return Err(EngineError::internal("this is not a prepared font"));
        }
        let name_length = cursor.u16()? as usize;
        let name = String::from_utf8(cursor.take(name_length)?.to_vec()).map_err(EngineError::internal)?;
        let units_per_em = cursor.u16()?.max(1);
        let ascent = cursor.i16()?;
        let descent = cursor.i16()?;
        let cap_height = cursor.i16()?;
        let italic_angle = cursor.i16()?;
        let bounds = [cursor.i16()?, cursor.i16()?, cursor.i16()?, cursor.i16()?];
        let fixed_pitch = cursor.u16()? != 0;
        let count = cursor.u32()? as usize;
        let mut glyphs = BTreeMap::new();
        for _ in 0..count {
            let character = char::from_u32(cursor.u32()?).ok_or_else(|| EngineError::internal("a prepared font names a character that does not exist"))?;
            let glyph = cursor.u16()?;
            let advance = cursor.u16()?;
            glyphs.insert(character, (glyph, advance));
        }
        let length = cursor.u32()? as usize;
        let program = cursor.take(length)?.to_vec();
        Ok(Self { name, units_per_em, ascent, descent, cap_height, italic_angle, bounds, fixed_pitch, glyphs, program })
    }

    /// The width of a glyph in thousandths of the font size, as the file states it.
    fn width(&self, advance: u16) -> i64 {
        (f64::from(advance) * 1000.0 / f64::from(self.units_per_em)).round() as i64
    }

    fn scaled(&self, value: i16) -> i64 {
        (f64::from(value) * 1000.0 / f64::from(self.units_per_em)).round() as i64
    }

    /// Six letters that stand for the characters of this font, as a font that holds only part of
    /// its characters has to carry in front of its name.
    fn tag(&self) -> String {
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        let mut feed = |byte: u8| {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        };
        self.name.bytes().for_each(&mut feed);
        for character in self.glyphs.keys() {
            (*character as u32).to_le_bytes().into_iter().for_each(&mut feed);
        }
        (0..6)
            .map(|_| {
                let letter = (b'A' + (hash % 26) as u8) as char;
                hash /= 26;
                letter
            })
            .collect()
    }

    /// The table that tells a reader which character each glyph stands for, so that the text can
    /// be searched and copied.
    fn to_unicode(&self) -> Vec<u8> {
        let mut pairs: Vec<(u16, char)> = self.glyphs.iter().map(|(character, (glyph, _))| (*glyph, *character)).collect();
        pairs.sort_unstable();
        let mut text = String::from(
            "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
        );
        for block in pairs.chunks(100) {
            text.push_str(&format!("{} beginbfchar\n", block.len()));
            for (glyph, character) in block {
                let mut units = [0u16; 2];
                let encoded: String = character.encode_utf16(&mut units).iter().map(|unit| format!("{unit:04X}")).collect();
                text.push_str(&format!("<{glyph:04X}> <{encoded}>\n"));
            }
            text.push_str("endbfchar\n");
        }
        text.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
        text.into_bytes()
    }

    /// Put the font into a document. The answer is the object a page names as its font.
    fn embed(&self, document: &mut Document) -> ObjectId {
        let name = format!("{}+{}", self.tag(), self.name);
        let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::new(6));
        let compressed = encoder.write_all(&self.program).ok().and_then(|_| encoder.finish().ok());
        let program = match compressed {
            Some(compressed) => Stream::new(dictionary! { "Length1" => self.program.len() as i64, "Filter" => "FlateDecode" }, compressed),
            None => Stream::new(dictionary! { "Length1" => self.program.len() as i64 }, self.program.clone()),
        };
        let program = document.add_object(program.with_compression(false));

        let slanted = self.italic_angle != 0;
        let flags: i64 = 4 | if self.fixed_pitch { 1 } else { 0 } | if slanted { 64 } else { 0 };
        let descriptor = document.add_object(dictionary! {
            "Type" => "FontDescriptor",
            "FontName" => Object::Name(name.clone().into_bytes()),
            "Flags" => flags,
            "FontBBox" => self.bounds.iter().map(|side| Object::Integer(self.scaled(*side))).collect::<Vec<_>>(),
            "ItalicAngle" => real(f64::from(self.italic_angle) / 10.0),
            "Ascent" => self.scaled(self.ascent),
            "Descent" => self.scaled(self.descent),
            "CapHeight" => self.scaled(self.cap_height),
            "StemV" => 80,
            "FontFile2" => program,
        });

        // The glyphs were numbered from 1 in the order of their characters; runs of numbers that
        // follow each other are written together.
        let mut by_glyph: Vec<(u16, i64)> = self.glyphs.values().map(|(glyph, advance)| (*glyph, self.width(*advance))).collect();
        by_glyph.sort_unstable();
        by_glyph.dedup();
        let mut widths: Vec<Object> = Vec::new();
        let mut run: Vec<Object> = Vec::new();
        let mut run_start = 0u16;
        let mut expected = 0u16;
        for (glyph, width) in by_glyph {
            if run.is_empty() || glyph != expected {
                if !run.is_empty() {
                    widths.push(Object::Integer(i64::from(run_start)));
                    widths.push(Object::Array(std::mem::take(&mut run)));
                }
                run_start = glyph;
            }
            run.push(Object::Integer(width));
            expected = glyph.wrapping_add(1);
        }
        if !run.is_empty() {
            widths.push(Object::Integer(i64::from(run_start)));
            widths.push(Object::Array(run));
        }

        let descendant = document.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "CIDFontType2",
            "BaseFont" => Object::Name(name.clone().into_bytes()),
            "CIDSystemInfo" => dictionary! {
                "Registry" => Object::string_literal("Adobe"),
                "Ordering" => Object::string_literal("Identity"),
                "Supplement" => 0,
            },
            "FontDescriptor" => descriptor,
            "DW" => 1000,
            "W" => widths,
            "CIDToGIDMap" => "Identity",
        });
        let to_unicode = document.add_object(Stream::new(Dictionary::new(), self.to_unicode()));
        document.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type0",
            "BaseFont" => Object::Name(name.into_bytes()),
            "Encoding" => "Identity-H",
            "DescendantFonts" => vec![Object::Reference(descendant)],
            "ToUnicode" => to_unicode,
        })
    }
}

/// A stretch of a line that one font draws.
#[derive(Debug, Clone, PartialEq)]
pub struct Run {
    /// 0 for the built-in font, otherwise the place of the font that was added, counted from 1.
    pub font: usize,
    /// What a page writes to show the stretch: a string of the content stream.
    pub shown: String,
    /// How wide the stretch is, in thousandths of the font size.
    pub width: i64,
}

/// The fonts of one job: the built-in font of its look, and the fonts that were added for the
/// characters it lacks.
pub struct Fonts {
    face: Face,
    extra: Vec<ExtraFont>,
}

impl Fonts {
    pub fn new(face: Face) -> Self {
        Self { face, extra: Vec::new() }
    }

    pub fn face(&self) -> Face {
        self.face
    }

    /// Add a prepared font. A font that has none of the characters is not kept.
    pub fn add(&mut self, font: ExtraFont) {
        if !font.glyphs.is_empty() {
            self.extra.push(font);
        }
    }

    fn font_for(&self, character: char) -> Option<usize> {
        if win_ansi(character).is_some() {
            return Some(0);
        }
        self.extra.iter().position(|font| font.glyphs.contains_key(&character)).map(|position| position + 1)
    }

    /// The characters of `text` that no font of the job can draw, each once, in order.
    pub fn missing(&self, text: &str) -> String {
        let mut missing: Vec<char> = text.chars().filter(|character| !character.is_whitespace() && self.font_for(*character).is_none()).collect();
        missing.sort_unstable();
        missing.dedup();
        missing.into_iter().collect()
    }

    /// Cut a line into stretches so that every character is drawn by a font that has it: the
    /// built-in font where it can, then the added fonts in their order. A space stays with the
    /// font of the character before it. A character no font has is left out.
    pub fn runs(&self, text: &str) -> Vec<Run> {
        let mut runs: Vec<Run> = Vec::new();
        let mut current: Option<usize> = None;
        let mut codes: Vec<u8> = Vec::new();
        let mut glyphs: Vec<u16> = Vec::new();
        let mut width = 0i64;

        let close = |font: Option<usize>, codes: &mut Vec<u8>, glyphs: &mut Vec<u16>, width: &mut i64, runs: &mut Vec<Run>| {
            let Some(font) = font else { return };
            if codes.is_empty() && glyphs.is_empty() {
                return;
            }
            let shown = if font == 0 { literal(codes) } else { format!("<{}>", glyphs.iter().map(|glyph| format!("{glyph:04X}")).collect::<String>()) };
            runs.push(Run { font, shown, width: *width });
            codes.clear();
            glyphs.clear();
            *width = 0;
        };

        for character in text.chars() {
            let space = character.is_whitespace();
            let chosen = if space { current.unwrap_or(0) } else { self.font_for(character).unwrap_or(usize::MAX) };
            if chosen == usize::MAX {
                continue;
            }
            if current != Some(chosen) {
                close(current, &mut codes, &mut glyphs, &mut width, &mut runs);
                current = Some(chosen);
            }
            // Any kind of space is drawn as the plain space of the font.
            let character = if space { ' ' } else { character };
            if chosen == 0 {
                let code = win_ansi(character).unwrap_or(b' ');
                codes.push(code);
                width += i64::from(self.face.standard_width(code));
            } else {
                let font = &self.extra[chosen - 1];
                match font.glyphs.get(&character) {
                    Some((glyph, advance)) => {
                        glyphs.push(*glyph);
                        width += font.width(*advance);
                    }
                    // A font without a space: the line moves on by a quarter of the font size.
                    None => {
                        close(current, &mut codes, &mut glyphs, &mut width, &mut runs);
                        codes.push(b' ');
                        width += i64::from(self.face.standard_width(b' '));
                        current = Some(0);
                    }
                }
            }
        }
        close(current, &mut codes, &mut glyphs, &mut width, &mut runs);
        runs
    }

    /// How wide a line is at this font size.
    pub fn width(&self, text: &str, size: f64) -> f64 {
        self.runs(text).iter().map(|run| run.width).sum::<i64>() as f64 * size / 1000.0
    }
}

/// A string of a content stream for these codes: `(Page 1)`.
fn literal(codes: &[u8]) -> String {
    let mut text = String::with_capacity(codes.len() + 2);
    text.push('(');
    for &code in codes {
        match code {
            b'(' | b')' | b'\\' => {
                text.push('\\');
                text.push(code as char);
            }
            0x20..=0x7E => text.push(code as char),
            _ => text.push_str(&format!("\\{code:03o}")),
        }
    }
    text.push(')');
    text
}

/// The font objects of one document; each is made when a page first needs it.
#[derive(Default)]
pub struct Embedded {
    standard: Option<ObjectId>,
    extra: BTreeMap<usize, ObjectId>,
}

impl Fonts {
    /// The object a page names to use font `font` of a run.
    pub fn object(&self, document: &mut Document, embedded: &mut Embedded, font: usize) -> ObjectId {
        if font == 0 {
            return *embedded.standard.get_or_insert_with(|| {
                document.add_object(dictionary! {
                    "Type" => "Font",
                    "Subtype" => "Type1",
                    "BaseFont" => self.face.standard_font(),
                    "Encoding" => "WinAnsiEncoding",
                })
            });
        }
        *embedded.extra.entry(font).or_insert_with(|| self.extra[font - 1].embed(document))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sans() -> Fonts {
        Fonts::new(Face { family: Family::Sans, bold: false, italic: false })
    }

    fn extra(name: &str, characters: &str) -> ExtraFont {
        let glyphs = characters.chars().enumerate().map(|(index, character)| (character, (index as u16 + 1, 500))).collect();
        ExtraFont { name: name.to_string(), units_per_em: 1000, ascent: 800, descent: -200, cap_height: 700, italic_angle: 0, bounds: [0, -200, 1000, 800], fixed_pitch: false, glyphs, program: vec![0; 16] }
    }

    #[test]
    fn latin_characters_have_their_codes() {
        assert_eq!(win_ansi('A'), Some(65));
        assert_eq!(win_ansi('é'), Some(0xE9));
        assert_eq!(win_ansi('€'), Some(128));
        assert_eq!(win_ansi('–'), Some(150));
        assert_eq!(win_ansi('Ж'), None);
        assert_eq!(win_ansi('\n'), None);
    }

    #[test]
    fn a_line_is_as_wide_as_the_font_tables_say() {
        let fonts = sans();
        // "Page 1": 667 + 556 + 556 + 556 + 278 + 556 thousandths.
        assert_eq!(fonts.width("Page 1", 10.0), 31.69);
        let mono = Fonts::new(Face { family: Family::Mono, bold: true, italic: false });
        assert_eq!(mono.width("abc", 10.0), 18.0);
        assert_eq!(mono.face().standard_font(), "Courier-Bold");
    }

    #[test]
    fn every_character_goes_to_the_first_font_that_has_it() {
        let mut fonts = sans();
        assert_eq!(fonts.missing("Страница 2 / 頁"), "Саинртц頁");
        fonts.add(extra("NotoSans-Regular", "Страниц"));
        fonts.add(extra("DroidSansFallback", "頁"));
        assert_eq!(fonts.missing("Страница 2 / 頁"), "");
        let runs = fonts.runs("Страница 2 / 頁");
        assert_eq!(runs.len(), 3);
        // The space after the word stays with the word's font, which has no space: it is drawn by the built-in font.
        assert_eq!((runs[0].font, runs[0].shown.as_str()), (1, "<00010002000300040005000600070004>"));
        assert_eq!((runs[1].font, runs[1].shown.as_str()), (0, "( 2 / )"));
        assert_eq!((runs[2].font, runs[2].shown.as_str()), (2, "<0001>"));
        assert_eq!(runs[0].width, 8 * 500);
    }

    #[test]
    fn strings_are_written_safely() {
        assert_eq!(literal(b"a(b)\\"), "(a\\(b\\)\\\\)");
        assert_eq!(literal(&[0xE9, 150]), "(\\351\\226)");
    }

    #[test]
    fn a_character_no_font_has_is_left_out() {
        let fonts = sans();
        let runs = fonts.runs("a☃b");
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].shown, "(ab)");
        assert_eq!(fonts.missing("a☃b ☃"), "☃");
    }
}
