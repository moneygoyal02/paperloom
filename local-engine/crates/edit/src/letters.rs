//! The fonts of a job that writes in more than one face.
//!
//! Latin text is drawn with the fonts every PDF reader has built in. For any other character a
//! font file is asked for, one at a time (`wanted`), and what comes back - the font, cut down to
//! the characters that were asked for - is added to the face that needed it (`font`).

use std::collections::BTreeSet;

use paperloom_core::session::Context;
use paperloom_core::text::{win_ansi, Embedded, ExtraFont, Face, Fonts};

struct Set {
    face: Face,
    fonts: Fonts,
    /// The characters written in this face that its built-in font lacks.
    beyond: BTreeSet<char>,
    /// How many of the font files for other alphabets have been asked for.
    offered: usize,
    /// The fonts that were added, once more: for whoever writes the same text in another face.
    added: Vec<ExtraFont>,
}

impl Set {
    fn missing(&self) -> String {
        self.fonts.missing(&self.beyond.iter().collect::<String>())
    }
}

/// Every face a job writes in, with the fonts that were added to it.
#[derive(Default)]
pub struct Letters {
    sets: Vec<Set>,
    told: bool,
}

impl Letters {
    /// Text that will be written in this face.
    pub fn add(&mut self, face: Face, text: &str) {
        let position = match self.sets.iter().position(|set| set.face == face) {
            Some(position) => position,
            None => {
                self.sets.push(Set { face, fonts: Fonts::new(face), beyond: BTreeSet::new(), offered: 0, added: Vec::new() });
                self.sets.len() - 1
            }
        };
        self.sets[position].beyond.extend(text.chars().filter(|character| !character.is_whitespace() && win_ansi(*character).is_none()));
    }

    /// The face that is asking, the font file it asks for, and the characters it needs.
    fn asking(&self) -> Option<(usize, &'static str, String)> {
        self.sets.iter().enumerate().find_map(|(index, set)| {
            let file = *set.face.companions().get(set.offered)?;
            let missing = set.missing();
            (!missing.is_empty()).then_some((index, file, missing))
        })
    }

    /// See `Tool::font_wanted`.
    pub fn wanted(&self) -> Option<(&'static str, String)> {
        self.asking().map(|(_, file, missing)| (file, missing))
    }

    /// See `Tool::font`.
    pub fn font(&mut self, font: Option<ExtraFont>) {
        if let Some((index, _, _)) = self.asking() {
            let set = &mut self.sets[index];
            set.offered += 1;
            if let Some(font) = font.filter(|font| !font.glyphs.is_empty()) {
                set.added.push(font.clone());
                set.fonts.add(font);
            }
        }
    }

    /// The fonts of a face that text was announced for.
    pub fn fonts(&self, face: Face) -> Option<(usize, &Fonts)> {
        self.sets.iter().enumerate().find(|(_, set)| set.face == face).map(|(index, set)| (index, &set.fonts))
    }

    /// The fonts that were added to a face, for whoever writes the same text in another one.
    pub fn added_to(&self, face: Face) -> &[ExtraFont] {
        self.sets.iter().find(|set| set.face == face).map_or(&[], |set| set.added.as_slice())
    }

    /// Say once which characters could not be drawn.
    pub fn tell(&mut self, cx: &mut Context) {
        if self.told {
            return;
        }
        self.told = true;
        let mut missing: BTreeSet<char> = BTreeSet::new();
        for set in &self.sets {
            missing.extend(set.missing().chars());
        }
        tell_missing(cx, &missing.into_iter().collect::<String>());
    }
}

/// The note about characters no font here can draw.
pub fn tell_missing(cx: &mut Context, missing: &str) {
    if !missing.is_empty() {
        let shown: String = missing.chars().take(40).collect();
        cx.note(format!("Some characters are not in the fonts that are available here and were left out: {shown}"));
    }
}

/// The font objects of one document, for the faces of a job.
#[derive(Default)]
pub struct Inked {
    embedded: Vec<Embedded>,
}

impl Inked {
    /// What `Fonts::object` needs for the face at this place.
    pub fn of(&mut self, index: usize) -> &mut Embedded {
        if self.embedded.len() <= index {
            self.embedded.resize_with(index + 1, Embedded::default);
        }
        &mut self.embedded[index]
    }
}

#[cfg(test)]
mod tests {
    use paperloom_core::text::Family;

    use super::*;

    fn face(family: Family, bold: bool) -> Face {
        Face { family, bold, italic: false }
    }

    fn font(name: &str, characters: &str) -> ExtraFont {
        let glyphs = characters.chars().enumerate().map(|(index, character)| (character, (index as u16 + 1, 500))).collect();
        ExtraFont { name: name.to_string(), units_per_em: 1000, ascent: 800, descent: -200, cap_height: 700, italic_angle: 0, bounds: [0, -200, 1000, 800], fixed_pitch: false, glyphs, program: vec![0; 16] }
    }

    #[test]
    fn every_face_asks_for_what_it_lacks() {
        let mut letters = Letters::default();
        letters.add(face(Family::Sans, false), "Latin only");
        letters.add(face(Family::Serif, true), "Жук");
        letters.add(face(Family::Mono, false), "頁 and Ж");
        assert_eq!(letters.wanted(), Some(("NotoSans-Bold", "Жку".to_string())));
        letters.font(Some(font("NotoSans-Bold", "Жку")));
        // The serif face has all it needs; the next one asks.
        assert_eq!(letters.wanted(), Some(("NotoSans-Regular", "Ж頁".to_string())));
        letters.font(Some(font("NotoSans-Regular", "Ж")));
        assert_eq!(letters.wanted(), Some(("DroidSansFallback", "頁".to_string())));
        // A font that could not be had: the question is not asked again.
        letters.font(None);
        assert_eq!(letters.wanted(), None);
        assert!(letters.fonts(face(Family::Mono, false)).is_some_and(|(index, fonts)| index == 2 && fonts.missing("頁Ж") == "頁"));
        assert!(letters.fonts(face(Family::Sans, true)).is_none());
    }
}
