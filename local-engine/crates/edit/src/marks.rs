//! Marks that follow the text of a page: where the text under a dragged box is, and where a
//! phrase stands.
//!
//! The text of a page is not something this crate can read; whoever can gives it as lines of
//! characters with their places (`Reader`). Places are in points, in the page as it is shown:
//! after its rotation, from the top left corner, y downwards.

use paperloom_core::lopdf::{Document, ObjectId};
use paperloom_core::session::Context;
use paperloom_core::Outcome;

/// The kinds of element that are marks on text.
pub const MARKS: [&str; 3] = ["highlight", "underline", "strikeout"];

pub fn is_mark(kind: &str) -> bool {
    MARKS.contains(&kind)
}

/// One character of a page.
#[derive(Clone, Debug, PartialEq)]
pub struct Glyph {
    pub character: char,
    /// Where the character starts on its baseline, and where the next one would start.
    pub origin: (f64, f64),
    pub end: (f64, f64),
    /// The height of the letters.
    pub size: f64,
}

/// One line of text, in the order it is read.
#[derive(Clone, Debug, PartialEq)]
pub struct TextLine {
    pub glyphs: Vec<Glyph>,
    /// The direction of the baseline, of length 1.
    pub direction: (f64, f64),
}

/// A place on a page that is to be emptied: a box in points from the top left corner of the
/// page as it is shown, and the colour the place is filled with afterwards, if any.
#[derive(Clone, Debug, PartialEq)]
pub struct Area {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub fill: Option<[f64; 3]>,
}

/// Reads the text of the pages of the file that is being worked on - and, since whoever can
/// read a page knows what lies where on it, takes things out of a page.
pub trait Reader {
    /// The lines of page `page`, counted from 0, as the file has it - whatever this job has
    /// done to the page since.
    fn lines(&mut self, page: usize) -> Outcome<Vec<TextLine>>;

    /// Take out of a page what lies under these areas: its letters, the pixels of its
    /// pictures, the drawings and remarks that lie in them. What is taken out is gone from the
    /// file, not covered. The page - number `index`, counted from 0, as the file has it - has
    /// been turned upright. With `strict`, a drawing goes when an area touches it; otherwise
    /// when an area covers it.
    fn erase(&mut self, _cx: &mut Context, _document: &mut Document, _index: usize, _page: ObjectId, _areas: &[Area], _strict: bool) -> Outcome<()> {
        Err(crate::cannot_see_pages("Erasing content"))
    }
}

/// The corners of a stretch of text: where it starts, above and below, and where it ends,
/// above and below - in that order, which is the order PDF readers write and expect.
pub type Quad = [(f64, f64); 4];

/// How far a letter reaches above and below its baseline, as parts of its height: what fonts
/// commonly say about themselves, and what the reader of pages uses for its own boxes.
const ASCENT: f64 = 0.95;
const DESCENT: f64 = 0.25;

fn separates_words(character: char) -> bool {
    character.is_whitespace()
}

impl TextLine {
    /// Across the baseline, towards the top of the letters.
    fn up(&self) -> (f64, f64) {
        (self.direction.1, -self.direction.0)
    }

    /// The middle of a character: half way along it, and half way up its box.
    fn middle(&self, glyph: &Glyph) -> (f64, f64) {
        let up = self.up();
        let raised = (ASCENT - DESCENT) / 2.0 * glyph.size;
        ((glyph.origin.0 + glyph.end.0) / 2.0 + up.0 * raised, (glyph.origin.1 + glyph.end.1) / 2.0 + up.1 * raised)
    }

    /// The corners of the stretch of the line that holds the characters at these places.
    pub fn stretch(&self, picked: &[usize]) -> Option<Quad> {
        self.quad(picked)
    }

    /// The corners of the stretch of the line that holds these characters.
    fn quad(&self, picked: &[usize]) -> Option<Quad> {
        let first = self.glyphs.get(*picked.first()?)?;
        let along = |point: (f64, f64)| (point.0 - first.origin.0) * self.direction.0 + (point.1 - first.origin.1) * self.direction.1;
        let (mut from, mut to, mut size) = (f64::INFINITY, f64::NEG_INFINITY, 0.0f64);
        for &index in picked {
            let glyph = self.glyphs.get(index)?;
            from = from.min(along(glyph.origin)).min(along(glyph.end));
            to = to.max(along(glyph.origin)).max(along(glyph.end));
            size = size.max(glyph.size);
        }
        let up = self.up();
        let at = |distance: f64, raised: f64| (first.origin.0 + self.direction.0 * distance + up.0 * raised, first.origin.1 + self.direction.1 * distance + up.1 * raised);
        Some([at(from, ASCENT * size), at(to, ASCENT * size), at(from, -DESCENT * size), at(to, -DESCENT * size)])
    }
}

/// The corners of an upright box: left, top, right, bottom.
pub fn box_quad(area: (f64, f64, f64, f64)) -> Quad {
    let (left, top, right, bottom) = area;
    [(left, top), (right, top), (left, bottom), (right, bottom)]
}

/// The text under a box that was dragged over the page: for every line, the stretch of the
/// characters whose middle lies in the box. Nothing when the box holds no text.
pub fn box_quads(lines: &[TextLine], area: (f64, f64, f64, f64)) -> Vec<Quad> {
    let (left, top, right, bottom) = area;
    let mut quads = Vec::new();
    for line in lines {
        let picked: Vec<usize> = line
            .glyphs
            .iter()
            .enumerate()
            .filter(|(_, glyph)| !separates_words(glyph.character))
            .filter(|(_, glyph)| {
                let (x, y) = line.middle(glyph);
                x >= left && x <= right && y >= top && y <= bottom
            })
            .map(|(index, _)| index)
            .collect();
        quads.extend(line.quad(&picked));
    }
    quads
}

/// A character of the page as it is searched: in small letters, with the place it came from.
/// A gap between words, and between lines, is one space that came from nowhere.
#[derive(Clone, Copy, PartialEq)]
struct Letter {
    character: char,
    from: Option<(usize, usize)>,
}

fn is_hyphen(character: char) -> bool {
    matches!(character, '-' | '\u{ad}' | '\u{2010}')
}

/// The page as one run of letters. With `joined`, a word that was cut at the end of a line
/// with a hyphen is put together again. The second answer is whether that happened anywhere.
fn letters(lines: &[TextLine], joined: bool) -> (Vec<Letter>, bool) {
    let mut run: Vec<Letter> = Vec::new();
    let mut any_joined = false;
    for (line_index, line) in lines.iter().enumerate() {
        if line_index > 0 {
            let starts_small = line.glyphs.iter().find(|glyph| !separates_words(glyph.character)).is_some_and(|glyph| glyph.character.is_lowercase());
            let cut = run.len() >= 2 && run.last().is_some_and(|last| is_hyphen(last.character)) && run[run.len() - 2].character.is_alphabetic();
            if cut && starts_small {
                any_joined = true;
                if joined {
                    run.pop();
                }
            }
            if !(cut && starts_small && joined) && run.last().is_some_and(|last| last.character != ' ') {
                run.push(Letter { character: ' ', from: None });
            }
        }
        for (glyph_index, glyph) in line.glyphs.iter().enumerate() {
            if separates_words(glyph.character) {
                if run.last().is_some_and(|last| last.character != ' ') {
                    run.push(Letter { character: ' ', from: None });
                }
                continue;
            }
            run.extend(glyph.character.to_lowercase().map(|character| Letter { character, from: Some((line_index, glyph_index)) }));
        }
    }
    (run, any_joined)
}

/// A phrase as it is searched for: small letters, one space wherever it has white space, and
/// letters instead of the shapes that join two of them.
fn needle(phrase: &str) -> Vec<char> {
    let mut letters: Vec<char> = Vec::new();
    for character in phrase.trim().chars() {
        if character.is_whitespace() {
            if letters.last() != Some(&' ') {
                letters.push(' ');
            }
            continue;
        }
        let spelled: &str = match character {
            '\u{FB00}' => "ff",
            '\u{FB01}' => "fi",
            '\u{FB02}' => "fl",
            '\u{FB03}' => "ffi",
            '\u{FB04}' => "ffl",
            '\u{FB05}' | '\u{FB06}' => "st",
            _ => "",
        };
        if spelled.is_empty() {
            letters.extend(character.to_lowercase());
        } else {
            letters.extend(spelled.chars());
        }
    }
    letters
}

/// Where the phrase starts in the run, each place once and none inside another.
fn occurrences(run: &[Letter], wanted: &[char]) -> Vec<usize> {
    let mut found = Vec::new();
    if wanted.is_empty() || run.len() < wanted.len() {
        return found;
    }
    let mut start = 0;
    while start + wanted.len() <= run.len() {
        if run[start..start + wanted.len()].iter().zip(wanted).all(|(letter, character)| letter.character == *character) {
            found.push(start);
            start += wanted.len();
        } else {
            start += 1;
        }
    }
    found
}

/// Every place the phrase stands on the page, whatever its capitals: one stretch for every line
/// it is on. A phrase that runs over the end of a line is found, with a stretch on each line.
pub fn find(lines: &[TextLine], phrase: &str) -> Vec<Quad> {
    let wanted = needle(phrase);
    if wanted.is_empty() {
        return Vec::new();
    }
    let mut quads = Vec::new();
    let mut seen: Vec<(usize, usize)> = Vec::new();
    let (joined, any_joined) = letters(lines, true);
    let mut runs = vec![joined];
    if any_joined {
        // The same page with the hyphens left in: a word that is written with one is found too.
        runs.push(letters(lines, false).0);
    }
    for run in &runs {
        for start in occurrences(run, &wanted) {
            let places: Vec<(usize, usize)> = run[start..start + wanted.len()].iter().filter_map(|letter| letter.from).collect();
            let Some(first) = places.first().copied() else { continue };
            if seen.contains(&first) {
                continue;
            }
            seen.push(first);
            let mut on_line: Vec<usize> = Vec::new();
            let mut current = first.0;
            for (line, glyph) in places {
                if line != current {
                    quads.extend(lines[current].quad(&on_line));
                    on_line.clear();
                    current = line;
                }
                if on_line.last() != Some(&glyph) {
                    on_line.push(glyph);
                }
            }
            quads.extend(lines[current].quad(&on_line));
        }
    }
    quads
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A level line of letters ten points high and six wide, with its baseline at `y`.
    fn line(text: &str, x: f64, y: f64) -> TextLine {
        let glyphs = text
            .chars()
            .enumerate()
            .map(|(index, character)| Glyph { character, origin: (x + index as f64 * 6.0, y), end: (x + (index + 1) as f64 * 6.0, y), size: 10.0 })
            .collect();
        TextLine { glyphs, direction: (1.0, 0.0) }
    }

    fn page() -> Vec<TextLine> {
        vec![line("Quarterly revenue grew", 72.0, 100.0), line("by twelve per-", 72.0, 114.0), line("cent, well-", 72.0, 128.0), line("Known facts", 72.0, 142.0)]
    }

    #[test]
    fn a_box_marks_the_text_whose_middle_it_holds() {
        let lines = page();
        // Over the first two lines, from the second word on.
        let quads = box_quads(&lines, (72.0 + 10.0 * 6.0 - 1.0, 88.0, 400.0, 112.0));
        assert_eq!(quads.len(), 2);
        // "revenue grew": from the tenth character to the end of the line, 9.5 above and 2.5 below the baseline.
        assert_eq!(quads[0], [(132.0, 90.5), (204.0, 90.5), (132.0, 102.5), (204.0, 102.5)]);
        // The same on the second line: "per-" is what lies right of the left edge of the box.
        assert_eq!((quads[1][0].0, quads[1][1].0), (132.0, 156.0));
        // A box between two lines holds no text.
        assert!(box_quads(&lines, (72.0, 103.0, 400.0, 105.0)).is_empty());
    }

    #[test]
    fn a_phrase_is_found_whatever_its_capitals_and_spaces() {
        let lines = page();
        let quads = find(&lines, "  quarterly   REVENUE ");
        assert_eq!(quads.len(), 1);
        assert_eq!((quads[0][0].0, quads[0][1].0), (72.0, 72.0 + 17.0 * 6.0));
        assert!(find(&lines, "zebra crossing").is_empty());
        assert!(find(&lines, "   ").is_empty());
    }

    #[test]
    fn a_phrase_that_runs_over_the_end_of_a_line_has_a_stretch_on_each() {
        let lines = page();
        let quads = find(&lines, "grew by twelve");
        assert_eq!(quads.len(), 2);
        assert_eq!(quads[0][0].1, 90.5);
        assert_eq!(quads[1][0].1, 104.5);
    }

    #[test]
    fn a_word_cut_at_the_end_of_a_line_is_found_whole_and_one_with_a_hyphen_too() {
        let lines = page();
        // "per-" + "cent" is "percent" ...
        assert_eq!(find(&lines, "percent").len(), 2);
        // ... a hyphen before a capital is not a cut word ...
        assert_eq!(find(&lines, "well- known").len(), 2);
        assert!(find(&lines, "wellknown").is_empty());
        // ... and the word as it is printed is found as well.
        assert_eq!(find(&lines, "per-").len(), 1);
    }

    #[test]
    fn joined_letters_are_searched_as_letters() {
        let lines = vec![line("first flight", 10.0, 50.0)];
        assert_eq!(find(&lines, "\u{FB01}rst \u{FB02}ight").len(), 1);
    }

    #[test]
    fn text_in_any_direction_gets_its_own_corners() {
        // A line that runs down the page.
        let glyphs = "ab".chars().enumerate().map(|(index, character)| Glyph { character, origin: (50.0, 100.0 + index as f64 * 6.0), end: (50.0, 106.0 + index as f64 * 6.0), size: 10.0 }).collect();
        let lines = vec![TextLine { glyphs, direction: (0.0, 1.0) }];
        let quads = find(&lines, "ab");
        // "Up" for this text is to the right of the page.
        assert_eq!(quads, vec![[(59.5, 100.0), (59.5, 112.0), (47.5, 100.0), (47.5, 112.0)]]);
    }
}
