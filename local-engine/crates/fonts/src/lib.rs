//! Prepares a font for text that the fonts built into PDF readers cannot draw.
//!
//! A font file has thousands of glyphs; a page number in Russian needs a dozen. Here a font file
//! is cut down to the glyphs of the characters that are asked for, and everything the engine
//! needs to know to put the result into a PDF is packed into one block of bytes, which the engine
//! reads with `paperloom_core::text::ExtraFont::decode`.
//!
//! It is a module of its own because most jobs never need it.

use subsetter::GlyphRemapper;

mod sfnt;

use sfnt::Font;

pub const FONTS_VERSION: &str = concat!("paperloom-fonts ", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrepareError {
    /// The bytes are not a font file this module reads.
    NotAFont,
    /// The font could not be cut down.
    Unusable,
}

/// The first bytes of a prepared font.
const MARK: &[u8; 4] = b"PLF1";

fn clamped(value: f32) -> i16 {
    value.round().clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16
}

/// Cut `font` down to the characters of `characters` that it has, and pack the result.
///
/// Characters the font lacks are simply not part of the result; the caller sees which are there.
/// A result without any character has no font file in it.
pub fn prepare(font: &[u8], characters: &str, fallback_name: &str) -> Result<Vec<u8>, PrepareError> {
    let face = Font::read(font).ok_or(PrepareError::NotAFont)?;

    let mut wanted: Vec<char> = characters.chars().filter(|character| !character.is_whitespace()).collect();
    wanted.sort_unstable();
    wanted.dedup();

    // Glyphs are numbered anew, from 1, in the order of their characters.
    let mut remapper = GlyphRemapper::new();
    let mut glyphs: Vec<(char, u16, u16)> = Vec::new();
    for character in wanted {
        let Some(glyph) = face.glyph(character).filter(|&glyph| glyph != 0) else { continue };
        glyphs.push((character, remapper.remap(glyph), face.advance(glyph)));
    }
    // With its space, where it has one, a line can stay in this font between two words.
    if !glyphs.is_empty() {
        if let Some(glyph) = face.glyph(' ').filter(|&glyph| glyph != 0) {
            glyphs.insert(0, (' ', remapper.remap(glyph), face.advance(glyph)));
        }
    }
    let program = if glyphs.is_empty() { Vec::new() } else { subsetter::subset(font, 0, &remapper).map_err(|_| PrepareError::Unusable)? };

    // The name a PDF knows the font by: the PostScript name the file states, or the one given.
    let name = face.postscript_name().unwrap_or_else(|| fallback_name.to_string());
    let bounds = face.bounds();
    let mut packed = Vec::with_capacity(program.len() + glyphs.len() * 8 + name.len() + 64);
    packed.extend_from_slice(MARK);
    packed.extend_from_slice(&(name.len() as u16).to_le_bytes());
    packed.extend_from_slice(name.as_bytes());
    packed.extend_from_slice(&face.units_per_em().to_le_bytes());
    packed.extend_from_slice(&face.ascender().to_le_bytes());
    packed.extend_from_slice(&face.descender().to_le_bytes());
    packed.extend_from_slice(&face.capital_height().unwrap_or_else(|| face.ascender()).to_le_bytes());
    packed.extend_from_slice(&clamped(face.italic_angle() * 10.0).to_le_bytes());
    for side in bounds {
        packed.extend_from_slice(&side.to_le_bytes());
    }
    packed.extend_from_slice(&u16::from(face.is_monospaced()).to_le_bytes());
    packed.extend_from_slice(&(glyphs.len() as u32).to_le_bytes());
    for (character, glyph, advance) in glyphs {
        packed.extend_from_slice(&(character as u32).to_le_bytes());
        packed.extend_from_slice(&glyph.to_le_bytes());
        packed.extend_from_slice(&advance.to_le_bytes());
    }
    packed.extend_from_slice(&(program.len() as u32).to_le_bytes());
    packed.extend_from_slice(&program);
    Ok(packed)
}

// --------------------------------------------------------------------------- browser interface

#[cfg(target_arch = "wasm32")]
mod browser {
    use wasm_bindgen::prelude::*;

    use super::PrepareError;

    /// Cut a font file down to the characters that are asked for. Fails with the text
    /// `not-a-font` or `unusable`.
    #[wasm_bindgen(js_name = prepareFont)]
    pub fn prepare_font(font: &[u8], characters: &str, fallback_name: &str) -> Result<Vec<u8>, JsValue> {
        super::prepare(font, characters, fallback_name).map_err(|problem| {
            JsValue::from_str(match problem {
                PrepareError::NotAFont => "not-a-font",
                PrepareError::Unusable => "unusable",
            })
        })
    }

    #[wasm_bindgen(js_name = fontsVersion)]
    pub fn fonts_version() -> String {
        super::FONTS_VERSION.to_string()
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    #[test]
    fn bytes_that_are_no_font_are_refused() {
        assert_eq!(prepare(b"%PDF-1.7 not a font", "abc", "Name"), Err(PrepareError::NotAFont));
        assert_eq!(prepare(&[], "abc", "Name"), Err(PrepareError::NotAFont));
    }

    /// The font files the application serves (public/engine), by the first part of their names.
    fn served(name: &str) -> Vec<u8> {
        let folder = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../public/engine");
        let file = std::fs::read_dir(&folder)
            .expect("public/engine")
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.path())
            .find(|path| path.extension().is_some_and(|ending| ending == "ttf") && path.file_name().and_then(|file| file.to_str()).is_some_and(|file| file.starts_with(&format!("{name}-")) && file.len() == name.len() + 1 + 16 + 4))
            .unwrap_or_else(|| panic!("no file for {name} in public/engine"));
        std::fs::read(file).expect("the font file")
    }

    /// What this module reads from each font file the application serves: how many characters
    /// have a glyph, a checksum over every such character with its glyph and the width of that
    /// glyph, and the measures of the font.
    ///
    /// Recorded in step 2b of phase 2, when this module's own reader (src/sfnt.rs) took the place
    /// of the crate ttf-parser 0.25.1, which is no longer maintained. Before the crate was taken
    /// out, both were compared on these five files: every character from U+0000 to U+10FFFF, the
    /// width of every glyph number, every measure and the names - all the same.
    #[allow(clippy::type_complexity)]
    const RECORDED: [(&str, u32, u64, u16, i16, i16, Option<i16>, f32, [i16; 4], Option<&str>); 5] = [
        ("NotoSans-Regular", 2793, 0x74d4_df13_82a6_55fb, 1000, 1069, -293, Some(714), 0.0, [-621, -389, 2800, 1067], Some("NotoSans-Regular")),
        ("NotoSans-Bold", 2793, 0x4086_3ed6_f0cb_469a, 1000, 1069, -293, Some(714), 0.0, [-631, -389, 2800, 1069], Some("NotoSans-Bold")),
        ("NotoSans-Italic", 2793, 0x16ba_eaed_f11f_e10f, 1000, 1069, -293, Some(714), -12.0, [-665, -389, 2767, 1084], Some("NotoSans-Italic")),
        ("NotoSans-BoldItalic", 2793, 0xf38f_5e42_4810_639a, 1000, 1069, -293, Some(714), -12.0, [-596, -389, 2780, 1067], Some("NotoSans-BoldItalic")),
        // This file states no PostScript name; the engine gives it one.
        ("DroidSansFallback", 34020, 0x973b_82e3_6f2f_aee8, 256, 267, -68, Some(183), 0.0, [-143, -68, 287, 267], None),
    ];

    #[test]
    fn reads_the_served_fonts_as_recorded() {
        for (name, characters, checksum, units, ascender, descender, capital_height, italic_angle, bounds, stated_name) in RECORDED {
            let data = served(name);
            let font = Font::read(&data).expect("readable");

            let mut mapped = 0u32;
            let mut digest: u64 = 0xcbf2_9ce4_8422_2325;
            for character in (0..=0x10FFFFu32).filter_map(char::from_u32) {
                let Some(glyph) = font.glyph(character).filter(|&glyph| glyph != 0) else { continue };
                mapped += 1;
                for value in [character as u32, u32::from(glyph), u32::from(font.advance(glyph))] {
                    for byte in value.to_le_bytes() {
                        digest = (digest ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
                    }
                }
            }
            assert_eq!((mapped, digest), (characters, checksum), "{name}: characters, glyphs and widths");
            assert_eq!(font.units_per_em(), units, "{name}");
            assert_eq!((font.ascender(), font.descender(), font.capital_height()), (ascender, descender, capital_height), "{name}");
            assert_eq!(font.italic_angle(), italic_angle, "{name}");
            assert_eq!(font.bounds(), bounds, "{name}");
            assert_eq!(font.postscript_name().as_deref(), stated_name, "{name}");
            assert!(!font.is_monospaced(), "{name}");
        }
    }

    #[test]
    fn a_served_font_is_cut_down_to_what_is_asked_for() {
        let data = served("NotoSans-Regular");
        let packed = prepare(&data, "Жук и жаба", "Fallback").expect("prepared");
        assert_eq!(&packed[..4], MARK);
        let name_length = usize::from(u16::from_le_bytes([packed[4], packed[5]]));
        assert_eq!(&packed[6..6 + name_length], b"NotoSans-Regular");
        // Seven different letters and the space; the whole file has 455 kB, the cut one a few.
        let glyphs_at = 6 + name_length + 20;
        assert_eq!(u32::from_le_bytes(packed[glyphs_at..glyphs_at + 4].try_into().unwrap()), 8);
        assert!(packed.len() < 8_000, "{} bytes", packed.len());
        // A font without any of the characters gives a result without a font file in it.
        let none = prepare(&data, "中文", "Fallback").expect("prepared");
        assert!(none.len() < 64);
    }
}
