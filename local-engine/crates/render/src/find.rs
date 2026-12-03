//! Finding text on a page: the phrases a visitor typed, and the kinds of text that have a
//! shape - an e-mail address, a telephone number, the number of a card.
//!
//! A phrase is found whatever its capitals, also where it runs over the end of a line, and
//! where the page prints two of its letters as one shape. A kind of text is looked for line by
//! line. What is found is given as the stretch of the line it stands on - of the whole glyphs it
//! was read from, so that a letter that shares its shape with others brings the others along.

use paperloom_core::options::{as_text, find, items, Options};
use paperloom_core::{EngineError, Outcome};
use paperloom_edit::marks::{find as find_phrase, Glyph, Quad, TextLine};

use crate::pattern::{passes_card_check, Pattern};
use crate::text::PageText;

/// So many phrases at most are looked for.
const MOST_TERMS: usize = 100;
/// A phrase is at most this long, and at least two characters.
const LONGEST_TERM: usize = 200;

/// Something that was found on a page.
#[derive(Debug, Clone)]
pub struct Found {
    /// "text" for a phrase, otherwise the name of the kind.
    pub kind: String,
    /// The phrase as it was typed, or what the pattern matched.
    pub text: String,
    /// The corners of the stretch it stands on, in the page as it is shown: where it starts,
    /// above and below, and where it ends, above and below.
    pub quad: Quad,
}

/// What a job looks for.
pub struct Wanted {
    terms: Vec<String>,
    patterns: Vec<(String, Pattern)>,
}

impl Wanted {
    /// Read what a job asks for. A kind that does not exist is an error - or, with `lenient`,
    /// passed over, as the question the interface asks has always done.
    pub fn new(options: &Options, lenient: bool) -> Outcome<Self> {
        let terms = items(find(options, "terms")).iter().map(as_text).filter(|term| !term.trim().is_empty()).take(MOST_TERMS).collect();
        let mut patterns = Vec::new();
        for name in items(find(options, "patterns")).iter().map(as_text) {
            match Pattern::named(&name) {
                Some(pattern) => patterns.push((name, pattern)),
                None if lenient => {}
                None => return Err(EngineError::invalid(format!("Unknown pattern “{name}”."))),
            }
        }
        Ok(Self { terms, patterns })
    }

    pub fn is_empty(&self) -> bool {
        self.terms.is_empty() && self.patterns.is_empty()
    }

    /// The phrases as they are searched for.
    fn phrases(&self) -> impl Iterator<Item = String> + '_ {
        self.terms.iter().map(|term| term.trim().chars().take(LONGEST_TERM).collect::<String>()).filter(|phrase| phrase.chars().count() >= 2)
    }

    /// Everything of it that stands on a page.
    pub fn on_page(&self, page: &PageText) -> Vec<Found> {
        // The lines of the page, every character with the whole of what it was read from.
        let lines: Vec<TextLine> = page
            .blocks
            .iter()
            .flat_map(|block| &block.lines)
            .map(|line| TextLine {
                direction: (line.direction.x, line.direction.y),
                glyphs: line
                    .chars
                    .iter()
                    .map(|read| {
                        let (origin, end) = read.whole();
                        Glyph { character: read.character, origin: (origin.x, origin.y), end: (end.x, end.y), size: read.size }
                    })
                    .collect(),
            })
            .collect();

        let mut found = Vec::new();
        for phrase in self.phrases() {
            found.extend(find_phrase(&lines, &phrase).into_iter().map(|quad| Found { kind: "text".to_string(), text: phrase.clone(), quad }));
        }
        if self.patterns.is_empty() {
            return found;
        }
        for line in &lines {
            let characters: Vec<char> = line.glyphs.iter().map(|glyph| glyph.character).collect();
            for (name, pattern) in &self.patterns {
                for (start, end) in pattern.find_all(&characters) {
                    let matched = &characters[start..end];
                    // Sixteen digits in a row are not yet the number of a card.
                    if name == "card" && !passes_card_check(matched) {
                        continue;
                    }
                    let picked: Vec<usize> = (start..end).filter(|&index| !characters[index].is_whitespace()).collect();
                    if let Some(quad) = line.stretch(&picked) {
                        found.push(Found { kind: name.clone(), text: matched.iter().collect(), quad });
                    }
                }
            }
        }
        found
    }

    /// How often it stands in a text that is not on a page: the title of a bookmark, a comment.
    pub fn in_plain(&self, text: &str) -> usize {
        let folded: String = text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
        let mut count = 0;
        for phrase in self.phrases() {
            let wanted: String = phrase.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
            if !wanted.is_empty() {
                count += folded.matches(&wanted).count();
            }
        }
        if !self.patterns.is_empty() {
            for line in text.lines() {
                let characters: Vec<char> = line.chars().collect();
                for (name, pattern) in &self.patterns {
                    count += pattern.find_all(&characters).into_iter().filter(|(start, end)| name != "card" || passes_card_check(&characters[*start..*end])).count();
                }
            }
        }
        count
    }
}

#[cfg(test)]
mod tests {
    use paperloom_core::Value;

    use super::*;
    use crate::text::{Block, Char, Line, Point};

    /// A level line of letters ten points high and six wide, with its baseline at `y`.
    fn line(text: &str, x: f64, y: f64) -> Line {
        let chars = text
            .chars()
            .enumerate()
            .map(|(index, character)| Char {
                character,
                origin: Point { x: x + index as f64 * 6.0, y },
                end: Point { x: x + (index + 1) as f64 * 6.0, y },
                size: 10.0,
                made_up: false,
                glyph: None,
                stated: false,
                colour: [0; 3],
            })
            .collect();
        Line { chars, direction: Point { x: 1.0, y: 0.0 }, vertical: false }
    }

    fn page(lines: Vec<Line>) -> PageText {
        PageText { blocks: vec![Block { lines }], width: 600.0, height: 800.0, unknown: 0 }
    }

    fn wanted(terms: &[&str], patterns: &[&str]) -> Wanted {
        let list = |words: &[&str]| Value::List(words.iter().map(|word| Value::from(*word)).collect());
        Wanted::new(&[("terms".to_string(), list(terms)), ("patterns".to_string(), list(patterns))], false).unwrap()
    }

    #[test]
    fn phrases_and_kinds_are_found_where_they_stand() {
        let page = page(vec![
            line("Name: Dana Whitfield", 72.0, 100.0),
            line("Email: dana.whitfield@example.com", 72.0, 120.0),
            line("Card: 4111 1111 1111 1111", 72.0, 140.0),
            line("Not a card: 1234 5678 9012 3456", 72.0, 160.0),
        ]);
        let found = wanted(&["dana whitfield", "x"], &["email", "card"]).on_page(&page);
        let told: Vec<(&str, &str)> = found.iter().map(|found| (found.kind.as_str(), found.text.as_str())).collect();
        assert_eq!(told, [("text", "dana whitfield"), ("email", "dana.whitfield@example.com"), ("card", "4111 1111 1111 1111")]);
        // The phrase stands on the first line from its seventh character on.
        assert_eq!((found[0].quad[0].0, found[0].quad[1].0), (72.0 + 6.0 * 6.0, 72.0 + 20.0 * 6.0));
        assert_eq!(found[1].quad[0], (72.0 + 7.0 * 6.0, 120.0 - 9.5));
    }

    #[test]
    fn a_letter_that_shares_its_shape_brings_the_whole_shape() {
        // "office" printed with one shape for "ffi", 12 points wide, which the reader gives
        // as three letters of 4 points each.
        let mut printed = line("o", 100.0, 50.0);
        for (index, character) in "ffi".chars().enumerate() {
            let x = 106.0 + index as f64 * 4.0;
            printed.chars.push(Char {
                character,
                origin: Point { x, y: 50.0 },
                end: Point { x: x + 4.0, y: 50.0 },
                size: 10.0,
                made_up: false,
                glyph: Some((Point { x: 106.0, y: 50.0 }, Point { x: 118.0, y: 50.0 })),
                stated: false,
                colour: [0; 3],
            });
        }
        printed.chars.extend(line("ce", 118.0, 50.0).chars);
        let found = wanted(&["ice"], &[]).on_page(&page(vec![printed]));
        assert_eq!(found.len(), 1);
        // From the start of the shape, not from its last third.
        assert_eq!((found[0].quad[0].0, found[0].quad[1].0), (106.0, 130.0));
    }

    #[test]
    fn what_a_job_asks_for() {
        let unknown = Wanted::new(&[("patterns".to_string(), Value::List(vec![Value::from("passport")]))], false).err().unwrap();
        assert_eq!((unknown.code, unknown.message.as_str()), ("INVALID_OPTIONS", "Unknown pattern “passport”."));
        assert!(Wanted::new(&[("patterns".to_string(), Value::List(vec![Value::from("passport")]))], true).unwrap().is_empty());
        assert!(wanted(&["  "], &[]).is_empty());
        assert!(!wanted(&["a"], &[]).is_empty(), "given, though too short to be looked for");
        assert!(wanted(&["a"], &[]).on_page(&page(vec![line("a b a", 10.0, 10.0)])).is_empty());
    }

    #[test]
    fn text_that_is_not_on_a_page() {
        let wanted = wanted(&["Dana  Whitfield"], &["email"]);
        assert_eq!(wanted.in_plain("Prepared by DANA\nWHITFIELD <dana.whitfield@example.com>"), 2);
        assert_eq!(wanted.in_plain("Quarterly report"), 0);
    }
}
