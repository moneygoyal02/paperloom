//! Reads from a font file the few things this module has to know about it: which glyph draws a
//! character, how wide that glyph is, and the measures a PDF states about a font.
//!
//! Only the font files that Paperloom itself serves are read here (public/engine, with their
//! checksums in the manifest) - never a font a visitor brings. So this reader is strict where a
//! general one would be forgiving: a file it does not fully understand is refused, because no
//! font is better than a wrong glyph.
//!
//! The tables and their layout are those of the OpenType specification: `head`, `hhea`, `maxp`,
//! `hmtx`, `OS/2`, `post`, `name`, and `cmap` with its formats 4 and 12. Which of two values is
//! taken where the tables offer a choice follows what PDF tools commonly do (the same choices as
//! FreeType's): the line measures of `hhea` unless the font asks for those of `OS/2`.

use std::convert::TryFrom;

fn bytes_at<const N: usize>(data: &[u8], at: usize) -> Option<[u8; N]> {
    data.get(at..at.checked_add(N)?)?.try_into().ok()
}

fn u16_at(data: &[u8], at: usize) -> Option<u16> {
    bytes_at(data, at).map(u16::from_be_bytes)
}

fn i16_at(data: &[u8], at: usize) -> Option<i16> {
    bytes_at(data, at).map(i16::from_be_bytes)
}

fn u32_at(data: &[u8], at: usize) -> Option<u32> {
    bytes_at(data, at).map(u32::from_be_bytes)
}

/// One of the lists in which a font says which glyph draws which character.
enum Map<'a> {
    /// Format 4: ranges among the first 65,536 characters. With the number of ranges.
    Ranges(&'a [u8], usize),
    /// Format 12: ranges among all characters. With the number of ranges.
    Groups(&'a [u8], usize),
}

/// A font file, opened for reading.
pub struct Font<'a> {
    head: &'a [u8],
    hhea: &'a [u8],
    /// The widths; a font without them gives every glyph the width 0.
    hmtx: Option<&'a [u8]>,
    /// The version of the table and the table.
    os2: Option<(u16, &'a [u8])>,
    post: Option<&'a [u8]>,
    name: Option<&'a [u8]>,
    maps: Vec<Map<'a>>,
    glyphs: u16,
    /// How many glyphs have a width of their own; the others share the last one.
    widths: u16,
}

impl<'a> Font<'a> {
    /// Open a font file. `None` for anything that is not a single font this reader understands.
    pub fn read(data: &'a [u8]) -> Option<Self> {
        // TrueType outlines (two spellings) or PostScript outlines. A collection of fonts is not read.
        if !matches!(u32_at(data, 0)?, 0x0001_0000 | 0x7472_7565 | 0x4F54_544F) {
            return None;
        }
        let tables = usize::from(u16_at(data, 4)?);
        let table = |tag: &[u8; 4]| -> Option<&'a [u8]> {
            (0..tables).find_map(|index| {
                let record = 12 + index * 16;
                if data.get(record..record + 4)? != tag {
                    return None;
                }
                let start = u32_at(data, record + 8)? as usize;
                let length = u32_at(data, record + 12)? as usize;
                data.get(start..start.checked_add(length)?)
            })
        };

        let head = table(b"head").filter(|table| table.len() >= 54)?;
        if !(16..=16384).contains(&u16_at(head, 18)?) || u16_at(head, 50)? > 1 {
            return None;
        }
        let hhea = table(b"hhea").filter(|table| table.len() >= 36)?;
        let maxp = table(b"maxp")?;
        if !matches!(u32_at(maxp, 0)?, 0x0000_5000 | 0x0001_0000) {
            return None;
        }
        let glyphs = u16_at(maxp, 4).filter(|&count| count != 0)?;
        let widths = u16_at(hhea, 34)?;
        let hmtx = table(b"hmtx").filter(|table| widths != 0 && table.len() >= usize::from(widths) * 4);
        let os2 = table(b"OS/2").and_then(|table| {
            let version = u16_at(table, 0)?;
            let length = match version {
                0 => 78,
                1 => 86,
                2..=4 => 96,
                5 => 100,
                _ => return None,
            };
            (table.len() >= length).then_some((version, table))
        });
        let post = table(b"post").filter(|table| table.len() >= 32 && matches!(u32_at(table, 0), Some(0x0001_0000 | 0x0002_0000 | 0x0002_5000 | 0x0003_0000 | 0x0004_0000)));

        // The lists of characters, in the order of the file. Only those that count in Unicode.
        let cmap = table(b"cmap")?;
        let mut maps = Vec::new();
        for index in 0..usize::from(u16_at(cmap, 2)?) {
            let record = 4 + index * 8;
            let platform = u16_at(cmap, record)?;
            let encoding = u16_at(cmap, record + 2)?;
            let list = cmap.get(u32_at(cmap, record + 4)? as usize..)?;
            let format = u16_at(list, 0)?;
            let unicode = match platform {
                0 => true,
                3 => encoding == 1 || (encoding == 10 && format == 12),
                _ => false,
            };
            if !unicode {
                continue;
            }
            match format {
                4 => {
                    let ranges = usize::from(u16_at(list, 6)? / 2);
                    // Four lists of that length and one unused value in between.
                    if ranges == 0 || list.len() < 16 + ranges * 8 {
                        return None;
                    }
                    maps.push(Map::Ranges(list, ranges));
                }
                12 => {
                    let groups = u32_at(list, 12)? as usize;
                    if list.len() < groups.checked_mul(12)?.checked_add(16)? {
                        return None;
                    }
                    maps.push(Map::Groups(list, groups));
                }
                // Chooses between two forms of one character; no character is looked up there.
                14 => {}
                _ => return None,
            }
        }

        Some(Font { head, hhea, hmtx, os2, post, name: table(b"name"), maps, glyphs, widths })
    }

    /// The glyph that draws a character: the answer of the first list that knows the character.
    /// A list may answer with glyph 0, the font's sign for "not in this font".
    pub fn glyph(&self, character: char) -> Option<u16> {
        let code = u32::from(character);
        self.maps.iter().find_map(|map| match *map {
            Map::Ranges(list, ranges) => in_ranges(list, ranges, code),
            Map::Groups(list, groups) => in_groups(list, groups, code),
        })
    }

    /// How far the pen moves after a glyph, in the font's units.
    pub fn advance(&self, glyph: u16) -> u16 {
        let Some(hmtx) = self.hmtx else { return 0 };
        if glyph >= self.glyphs.max(self.widths) {
            return 0;
        }
        u16_at(hmtx, usize::from(glyph.min(self.widths - 1)) * 4).unwrap_or(0)
    }

    pub fn units_per_em(&self) -> u16 {
        u16_at(self.head, 18).unwrap_or(1000)
    }

    /// The box that holds every glyph: left, bottom, right, top.
    pub fn bounds(&self) -> [i16; 4] {
        [36, 38, 40, 42].map(|at| i16_at(self.head, at).unwrap_or(0))
    }

    /// Whether the font asks for the line measures of its `OS/2` table.
    fn typographic(&self) -> Option<&'a [u8]> {
        self.os2.filter(|&(version, table)| version >= 4 && u16_at(table, 62).unwrap_or(0) & 0x80 != 0).map(|(_, table)| table)
    }

    /// A line measure: from `OS/2` where the font asks for that; else from `hhea`, and where
    /// that says nothing, from `OS/2` after all - its typographic value, then its Windows value.
    fn line_measure(&self, in_hhea: usize, typographic: usize, windows: impl Fn(i16) -> i16, windows_at: usize) -> i16 {
        if let Some(table) = self.typographic() {
            return i16_at(table, typographic).unwrap_or(0);
        }
        let stated = i16_at(self.hhea, in_hhea).unwrap_or(0);
        match self.os2 {
            Some((_, table)) if stated == 0 => match i16_at(table, typographic).unwrap_or(0) {
                0 => windows(i16_at(table, windows_at).unwrap_or(0)),
                value => value,
            },
            _ => stated,
        }
    }

    pub fn ascender(&self) -> i16 {
        self.line_measure(4, 68, |value| value, 74)
    }

    /// Below the base line, so negative. (The Windows value is stated as a positive distance.)
    pub fn descender(&self) -> i16 {
        self.line_measure(6, 70, i16::wrapping_neg, 76)
    }

    /// The height of a capital letter, where the font states it.
    pub fn capital_height(&self) -> Option<i16> {
        self.os2.filter(|&(version, _)| version >= 2).and_then(|(_, table)| i16_at(table, 88))
    }

    /// How far the font leans, in degrees; 0 for an upright font.
    pub fn italic_angle(&self) -> f32 {
        self.post.and_then(|table| bytes_at(table, 4)).map_or(0.0, |bytes| i32::from_be_bytes(bytes) as f32 / 65536.0)
    }

    pub fn is_monospaced(&self) -> bool {
        self.post.and_then(|table| u32_at(table, 12)).is_some_and(|flag| flag != 0)
    }

    /// The PostScript name the font states for itself, cut down to the characters a PDF takes
    /// in the name of a font without escaping: the first such name in the file that has any.
    /// Only names that are written in Unicode are read.
    pub fn postscript_name(&self) -> Option<String> {
        const POSTSCRIPT_NAME: u16 = 6;
        let table = self.name?;
        let (version, count, texts_at) = (u16_at(table, 0)?, usize::from(u16_at(table, 2)?), usize::from(u16_at(table, 4)?));
        let records_end = 6 + count * 12;
        if version > 1 || table.len() < records_end {
            return None;
        }
        let texts = table.get(records_end.max(texts_at)..)?;
        for index in 0..count {
            let record = 6 + index * 12;
            let field = |number: usize| u16_at(table, record + number * 2).unwrap_or(0);
            let (platform, encoding, name, length, start) = (field(0), field(1), field(3), usize::from(field(4)), usize::from(field(5)));
            let text = texts.get(start..start + length)?;
            let unicode = platform == 0 || (platform == 3 && encoding <= 1);
            if name != POSTSCRIPT_NAME || !unicode {
                continue;
            }
            let units = text.chunks_exact(2).map(|pair| u16::from_be_bytes([pair[0], pair[1]]));
            let Ok(text) = char::decode_utf16(units).collect::<Result<String, _>>() else { continue };
            let kept: String = text.chars().filter(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.')).collect();
            if !kept.is_empty() {
                return Some(kept);
            }
        }
        None
    }
}

/// Look a character up in a list of format 4: ranges of characters, each with a rule for its glyphs.
fn in_ranges(list: &[u8], ranges: usize, code: u32) -> Option<u16> {
    let code = u16::try_from(code).ok()?;
    let ends = 14;
    let starts = ends + ranges * 2 + 2;
    let deltas = starts + ranges * 2;
    let offsets = deltas + ranges * 2;
    let (mut low, mut high) = (0, ranges);
    while low < high {
        let index = (low + high) / 2;
        if u16_at(list, ends + index * 2)? < code {
            low = index + 1;
            continue;
        }
        let start = u16_at(list, starts + index * 2)?;
        if start > code {
            high = index;
            continue;
        }
        let delta = u16_at(list, deltas + index * 2)?;
        let offset = u16_at(list, offsets + index * 2)?;
        // The glyph is the character plus a constant ...
        if offset == 0 {
            return Some(code.wrapping_add(delta));
        }
        // (Some fonts end their list with this value, which means nothing.)
        if offset == 0xFFFF {
            return None;
        }
        // ... or it stands in a list, that far behind the place where the offset itself stands.
        let place = offsets + index * 2 + usize::from(offset) + usize::from(code - start) * 2;
        return match u16_at(list, place)? {
            0 => None,
            glyph => Some(glyph.wrapping_add(delta)),
        };
    }
    None
}

/// Look a character up in a list of format 12: ranges of characters whose glyphs follow one another.
fn in_groups(list: &[u8], groups: usize, code: u32) -> Option<u16> {
    let (mut low, mut high) = (0, groups);
    while low < high {
        let index = low + (high - low) / 2;
        let group = 16 + index * 12;
        let (first, last) = (u32_at(list, group)?, u32_at(list, group + 4)?);
        if code < first {
            high = index;
        } else if code > last {
            low = index + 1;
        } else {
            return u16::try_from(u32_at(list, group + 8)?.checked_add(code - first)?).ok();
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(values: &[u16]) -> Vec<u8> {
        values.iter().flat_map(|value| value.to_be_bytes()).collect()
    }

    #[test]
    fn a_list_of_format_4_gives_glyphs_by_a_constant_or_from_a_list() {
        let list = words(&[
            4, 0, 0, 6, 0, 0, 0, // format, length and language (not read), three ranges, three search values (not read)
            0x0043, 0x0102, 0xFFFF, // where each range ends
            0,      // unused
            0x0041, 0x0100, 0xFFFF, // where each range starts
            0xFFC9, 0x0003, 0x0001, // the constant of each range
            0, 4, 0, // 0: character plus constant; else: how far behind this place the glyphs of the range stand
            7, 0, 9, // the glyphs of the second range
        ]);
        let glyph = |code: u32| in_ranges(&list, 3, code);
        // 'A' is 0x41; 0x41 + 0xFFC9 is 10, counted in 16 bits.
        assert_eq!([glyph(0x41), glyph(0x42), glyph(0x43)], [Some(10), Some(11), Some(12)]);
        assert_eq!([glyph(0x40), glyph(0x44), glyph(0xFF), glyph(0x103)], [None; 4]);
        // From the list, plus the constant; a 0 in the list means that the font lacks the character.
        assert_eq!([glyph(0x100), glyph(0x101), glyph(0x102)], [Some(10), None, Some(12)]);
        // The last range of every such list: it maps to glyph 0, "not in this font".
        assert_eq!(glyph(0xFFFF), Some(0));
        // Characters beyond the first 65,536 are never in a list of this format.
        assert_eq!(glyph(0x1_0041), None);
    }

    #[test]
    fn a_list_of_format_12_gives_glyphs_that_follow_one_another() {
        let mut list = words(&[12, 0, 0, 0, 0, 0]);
        for value in [2u32, 0x41, 0x43, 10, 0x1_F600, 0x1_F602, 500] {
            list.extend_from_slice(&value.to_be_bytes());
        }
        let glyph = |code: u32| in_groups(&list, 2, code);
        assert_eq!([glyph(0x41), glyph(0x43), glyph(0x1_F600), glyph(0x1_F602)], [Some(10), Some(12), Some(500), Some(502)]);
        assert_eq!([glyph(0x40), glyph(0x44), glyph(0x1_F5FF), glyph(0x1_F603), glyph(0x10_FFFF)], [None; 5]);
    }

    #[test]
    fn what_is_not_a_single_font_is_not_read() {
        assert!(Font::read(b"").is_none());
        assert!(Font::read(b"ttcf\0\x01\0\0\0\0\0\x02").is_none());
        // The right first bytes, and then nothing of what a font needs.
        assert!(Font::read(&[0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).is_none());
    }
}
