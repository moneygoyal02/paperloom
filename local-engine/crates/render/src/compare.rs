//! Compare PDF: what changed between two versions of a document, as a report.
//!
//! Two ways to compare. "Text" reads both documents, finds the passages that were added,
//! removed or changed, and shows the pages side by side with those passages marked. "Overlay"
//! draws the pages over each other and colours what only one of them has; it works for scans
//! and drawings, where there is no text to read.

use std::collections::BTreeSet;
use std::io::Write;

use hayro::hayro_interpret::{InterpreterCache, RenderContent};
use hayro::RenderCache;
use paperloom_core::forms::Forms;
use paperloom_core::lopdf::{dictionary, text_string, Dictionary, Document, Object, ObjectId, Stream};
use paperloom_core::merge::take_over;
use paperloom_core::options::{opt_str, Options};
use paperloom_core::pages::{crop_box, make_upright, Rect, Shared};
use paperloom_core::pdf::{new_file_id, real, OpenedPdf};
use paperloom_core::session::{Context, Draft, Tool};
use paperloom_core::text::{ExtraFont, Face, Family};
use paperloom_core::{plural, EngineError, InputFile, Outcome, Value};
use paperloom_edit::letters::{Inked, Letters};
use paperloom_edit::paint::{self, n, Names, States};
use paperloom_pixels::overlay::{overlay, shades_of, Shades};

use crate::content::page_bytes;
use crate::diff::{changes, Tag};
use crate::doc::{self, Round, Seen, Watch};
use crate::draw::{shown_size, Canvas, Paper};
use crate::text::{self, Bounds};

const REMOVED: [f64; 3] = [0.93, 0.26, 0.26];
const ADDED: [f64; 3] = [0.13, 0.66, 0.36];
/// Documents of more pages than this are not compared.
const MAX_PAGES: usize = 500;
/// The result lists at most this many changes one by one.
const MAX_LISTED: usize = 400;
/// The first page of the report names at most this many.
const MAX_NAMED: usize = 24;
/// The resolution pages are drawn at to be laid over each other.
const OVERLAY_DPI: f64 = 110.0;
/// Two pixels differ when their shades are further apart than this, of 255.
const APART: i16 = 48;
/// A page differs when more than this share of its pixels does.
const DIFFERS: f64 = 0.0002;

const PAPER: (f64, f64) = (595.28, 841.89);
const REGULAR: Face = Face { family: Family::Sans, bold: false, italic: false };
const STRONG: Face = Face { family: Family::Sans, bold: true, italic: false };

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Text,
    Overlay,
}

/// One of the two documents.
struct Version {
    name: String,
    seen: Seen,
    /// The document as the core holds it, for the pages that go into the report.
    opened: Option<OpenedPdf>,
}

/// One row of text of a document.
struct Row {
    page: usize,
    words: Vec<(Bounds, String)>,
    text: String,
}

/// A passage that is marked on a page: which page, where, and in which colour.
struct Marked {
    page: usize,
    area: Bounds,
}

/// One line of the first page of the report: its text, its size, and whether it is bold.
type Heading = (String, f64, bool);

/// A page of each document drawn over the other, as a picture that is ready for the report.
struct Overlay {
    width: u32,
    height: u32,
    packed: Vec<u8>,
    /// The size of the page it shows, in points.
    size: (f64, f64),
}

/// What comparing gave, until the report is written.
struct Found {
    headings: Vec<Heading>,
    stats: Vec<(String, Value)>,
    old_marks: Vec<Marked>,
    new_marks: Vec<Marked>,
    overlays: Vec<Overlay>,
    pairs: usize,
}

pub struct Compare {
    mode: Mode,
    /// When the report is made, as the page says it; nothing where the time is not known.
    made: Option<String>,
    versions: Vec<Version>,
    letters: Letters,
    found: Option<Found>,
    stats: Vec<(String, Value)>,
    written: bool,
}

fn two_files() -> EngineError {
    EngineError::invalid("Add exactly two PDFs to compare: the old version and the new version.")
}

/// A date as the page writes it into a job - `D:20261203142500+05'30'` - as a reader reads it.
fn readable_date(text: &str) -> Option<String> {
    let digits = text.strip_prefix("D:")?.get(..12)?;
    digits.bytes().all(|byte| byte.is_ascii_digit()).then(|| format!("{}-{}-{} {}:{}", &digits[..4], &digits[4..6], &digits[6..8], &digits[8..10], &digits[10..12]))
}

/// A text of at most `limit` characters; a longer one ends in three dots.
fn clip(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        text.to_string()
    } else {
        let mut clipped: String = text.chars().take(limit - 1).collect();
        clipped.push('…');
        clipped
    }
}

impl Compare {
    pub fn new(options: &Options) -> Outcome<Self> {
        let mode = if opt_str(options, "mode", "text", Some(&["text", "overlay"]), 20)? == "overlay" { Mode::Overlay } else { Mode::Text };
        let made = readable_date(&opt_str(options, "now", "", None, 40).unwrap_or_default());
        Ok(Self { mode, made, versions: Vec::new(), letters: Letters::default(), found: None, stats: Vec::new(), written: false })
    }

    /// The rows of text of a document, page by page, and whether it has any text at all.
    fn rows(cx: &mut Context, version: &mut Version) -> Outcome<Vec<Row>> {
        let watch = Watch::new();
        let mut settings = watch.settings.clone();
        // What a page itself says: remarks on it are not part of a version.
        settings.render_content = RenderContent::PAGE;
        let mut rows = Vec::new();
        let mut round = Round::default();
        for page in 0..version.seen.page_count() {
            if round.is_over() {
                version.seen.forget();
                round = Round::default();
            }
            let read = {
                let cache = InterpreterCache::new();
                text::read(version.seen.page(page)?, &cache, &settings)
            };
            round.read(&version.seen, page);
            for words in read.rows() {
                let text = words.iter().map(|word| word.text.as_str()).collect::<Vec<_>>().join(" ");
                rows.push(Row { page, words: words.into_iter().map(|word| (word.bounds, word.text)).collect(), text });
            }
        }
        watch.tell(cx, &version.name, "the comparison");
        Ok(rows)
    }

    fn compare_text(&mut self, cx: &mut Context) -> Outcome<Found> {
        let old_rows = Self::rows(cx, &mut self.versions[0])?;
        cx.progress(0.15, "Reading the documents");
        let new_rows = Self::rows(cx, &mut self.versions[1])?;
        cx.progress(0.3, "Comparing text");
        if old_rows.is_empty() && new_rows.is_empty() {
            return Err(EngineError::new("NO_TEXT", "Neither PDF has selectable text, so a text comparison is not possible. Use the “Content overlay” mode instead."));
        }

        let mut listed: Vec<Value> = Vec::new();
        let mut named: Vec<Heading> = Vec::new();
        let (mut added, mut removed, mut changed) = (0usize, 0usize, 0usize);
        let mut old_marks: Vec<Marked> = Vec::new();
        let mut new_marks: Vec<Marked> = Vec::new();
        let mut old_pages: BTreeSet<usize> = BTreeSet::new();
        let mut new_pages: BTreeSet<usize> = BTreeSet::new();
        let mut record = |old_page: Option<usize>, new_page: Option<usize>, old_text: &str, new_text: &str| {
            let kind = match (old_text.is_empty(), new_text.is_empty()) {
                (false, false) => {
                    changed += 1;
                    "changed"
                }
                (false, true) => {
                    removed += 1;
                    "removed"
                }
                _ => {
                    added += 1;
                    "added"
                }
            };
            let number = |page: Option<usize>| page.map_or(Value::Null, |page| Value::from(page + 1));
            if listed.len() < MAX_LISTED {
                listed.push(Value::Map(vec![
                    ("type".to_string(), Value::from(kind)),
                    ("oldPage".to_string(), number(old_page)),
                    ("newPage".to_string(), number(new_page)),
                    ("oldText".to_string(), Value::from(clip(old_text, 220))),
                    ("newText".to_string(), Value::from(clip(new_text, 220))),
                ]));
            }
            if named.len() < MAX_NAMED {
                let shown = |page: Option<usize>| page.map_or("-".to_string(), |page| (page + 1).to_string());
                let place = format!("p.{} > p.{}", shown(old_page), shown(new_page));
                named.push((
                    match kind {
                        "changed" => format!("{place}  “{}” > “{}”", clip(old_text, 60), clip(new_text, 60)),
                        "removed" => format!("{place}  removed: “{}”", clip(old_text, 110)),
                        _ => format!("{place}  added: “{}”", clip(new_text, 110)),
                    },
                    9.0,
                    false,
                ));
            }
        };

        let old_texts: Vec<&str> = old_rows.iter().map(|row| row.text.as_str()).collect();
        let new_texts: Vec<&str> = new_rows.iter().map(|row| row.text.as_str()).collect();
        for step in changes(&old_texts, &new_texts) {
            match step.tag {
                Tag::Equal => {}
                Tag::Delete => {
                    for row in &old_rows[step.first.0..step.first.1] {
                        old_marks.extend(row.words.iter().map(|(area, _)| Marked { page: row.page, area: *area }));
                        old_pages.insert(row.page);
                        record(Some(row.page), None, &row.text, "");
                    }
                }
                Tag::Insert => {
                    for row in &new_rows[step.second.0..step.second.1] {
                        new_marks.extend(row.words.iter().map(|(area, _)| Marked { page: row.page, area: *area }));
                        new_pages.insert(row.page);
                        record(None, Some(row.page), "", &row.text);
                    }
                }
                Tag::Replace => {
                    // Rows that were replaced by others are compared word by word.
                    let old_words: Vec<(usize, &Bounds, &str)> = old_rows[step.first.0..step.first.1].iter().flat_map(|row| row.words.iter().map(|(area, word)| (row.page, area, word.as_str()))).collect();
                    let new_words: Vec<(usize, &Bounds, &str)> = new_rows[step.second.0..step.second.1].iter().flat_map(|row| row.words.iter().map(|(area, word)| (row.page, area, word.as_str()))).collect();
                    let old_only: Vec<&str> = old_words.iter().map(|word| word.2).collect();
                    let new_only: Vec<&str> = new_words.iter().map(|word| word.2).collect();
                    for inner in changes(&old_only, &new_only) {
                        if inner.tag == Tag::Equal {
                            continue;
                        }
                        let gone = &old_words[inner.first.0..inner.first.1];
                        let come = &new_words[inner.second.0..inner.second.1];
                        for (page, area, _) in gone {
                            old_marks.push(Marked { page: *page, area: **area });
                            old_pages.insert(*page);
                        }
                        for (page, area, _) in come {
                            new_marks.push(Marked { page: *page, area: **area });
                            new_pages.insert(*page);
                        }
                        let old_text = gone.iter().map(|word| word.2).collect::<Vec<_>>().join(" ");
                        let new_text = come.iter().map(|word| word.2).collect::<Vec<_>>().join(" ");
                        record(gone.first().map(|word| word.0), come.first().map(|word| word.0), &old_text, &new_text);
                    }
                }
            }
        }
        drop(record);

        let identical = added + removed + changed == 0;
        let mut headings = self.first_headings();
        headings.push((if identical { "No text differences were found." } else { "Text differences" }.to_string(), 14.0, true));
        headings.push((format!("Changed passages: {changed}"), 11.0, false));
        headings.push((format!("Added passages: {added}"), 11.0, false));
        headings.push((format!("Removed passages: {removed}"), 11.0, false));
        headings.push((String::new(), 8.0, false));
        headings.extend(named);

        let pages = |pages: &BTreeSet<usize>| Value::List(pages.iter().map(|page| Value::from(page + 1)).collect());
        let truncated = added + removed + changed > listed.len();
        let stats = vec![
            ("mode".to_string(), Value::from("text")),
            ("identical".to_string(), Value::from(identical)),
            ("totals".to_string(), Value::Map(vec![("added".to_string(), Value::from(added)), ("removed".to_string(), Value::from(removed)), ("changed".to_string(), Value::from(changed))])),
            ("changes".to_string(), Value::List(listed)),
            ("pagesChangedOld".to_string(), pages(&old_pages)),
            ("pagesChangedNew".to_string(), pages(&new_pages)),
            ("truncated".to_string(), Value::from(truncated)),
        ];
        let pairs = self.versions[0].seen.page_count().max(self.versions[1].seen.page_count());
        Ok(Found { headings, stats, old_marks, new_marks, overlays: Vec::new(), pairs })
    }

    /// The lines every report starts with.
    fn first_headings(&self) -> Vec<Heading> {
        let mut headings: Vec<Heading> = vec![("Comparison report".to_string(), 22.0, true)];
        if let Some(made) = &self.made {
            headings.push((format!("Generated {made}"), 10.0, false));
        }
        headings.push((String::new(), 8.0, false));
        for (label, version) in ["Old version", "New version"].iter().zip(&self.versions) {
            headings.push((format!("{label}: {}  ({})", version.name, plural(version.seen.page_count(), "page")), 11.0, false));
        }
        headings.push((String::new(), 8.0, false));
        headings
    }

    fn compare_pictures(&mut self, cx: &mut Context) -> Outcome<Found> {
        let pairs = self.versions[0].seen.page_count().max(self.versions[1].seen.page_count());
        let watches = [Watch::new(), Watch::new()];
        let zoom = OVERLAY_DPI / 72.0;
        let mut canvas = Canvas::new();
        let mut overlays: Vec<Overlay> = Vec::with_capacity(pairs);
        let mut differing: Vec<(usize, f64)> = Vec::new();
        let mut rounds = [Round::default(), Round::default()];
        for index in 0..pairs {
            // Each page in shades of grey; a document that has no such page gives nothing.
            let mut shades: [Option<(u32, u32, Vec<u8>, (f64, f64))>; 2] = [None, None];
            for (which, version) in self.versions.iter_mut().enumerate() {
                if index >= version.seen.page_count() {
                    continue;
                }
                if rounds[which].is_over() {
                    version.seen.forget();
                    rounds[which] = Round::default();
                }
                let drawn = {
                    let page = version.seen.page(index)?;
                    let cache = RenderCache::new();
                    let pixels = canvas.draw(page, &cache, &watches[which].settings, zoom, Paper::White)?;
                    let size = shown_size(page);
                    let (width, height) = (pixels.width, pixels.height);
                    // The shades go into a list of their own, a quarter of the size; the
                    // pixels serve for the next page.
                    let grey = shades_of(&pixels.data);
                    canvas.take_back(pixels);
                    (width, height, grey, size)
                };
                rounds[which].read(&version.seen, index);
                shades[which] = Some(drawn);
            }
            // The picture has the size of the new page, or of the old one where there is no new one.
            let (width, height, size) = match (&shades[1], &shades[0]) {
                (Some(new), _) => (new.0, new.1, new.3),
                (None, Some(old)) => (old.0, old.1, old.3),
                (None, None) => continue,
            };
            fn side(side: &Option<(u32, u32, Vec<u8>, (f64, f64))>) -> Option<Shades<'_>> {
                side.as_ref().map(|(width, height, data, _)| Shades { width: *width, height: *height, data: data.as_slice() })
            }
            let (old, new) = (side(&shades[0]), side(&shades[1]));
            let (picture, different) = overlay(old.as_ref(), new.as_ref(), width, height, APART, REMOVED.map(|part| (part * 255.0) as u8), ADDED.map(|part| (part * 255.0) as u8));
            let share = different as f64 / (width as f64 * height as f64).max(1.0);
            if share > DIFFERS {
                differing.push((index + 1, (share * 10_000.0).round() / 100.0));
            }
            let mut encoder = flate2::write::ZlibEncoder::new(Vec::with_capacity(picture.len() / 20 + 1024), flate2::Compression::new(6));
            encoder.write_all(&picture).map_err(EngineError::internal)?;
            let mut packed = encoder.finish().map_err(EngineError::internal)?;
            packed.shrink_to_fit();
            overlays.push(Overlay { width, height, packed, size });
            cx.progress(0.85 * (index + 1) as f64 / pairs as f64, &format!("Overlaying page {} of {pairs}", index + 1));
        }
        for (watch, version) in watches.iter().zip(&self.versions) {
            watch.tell(cx, &version.name, "the comparison");
        }

        let identical = differing.is_empty();
        let mut headings = self.first_headings();
        headings.push((if identical { "No visual differences were found." } else { "Visual differences" }.to_string(), 14.0, true));
        headings.push((format!("Pages with differences: {} of {pairs}", differing.len()), 11.0, false));
        headings.push((String::new(), 8.0, false));
        for (page, percent) in differing.iter().take(30) {
            headings.push((format!("Page {page}: {percent}% of the page area differs"), 9.0, false));
        }
        let stats = vec![
            ("mode".to_string(), Value::from("overlay")),
            ("identical".to_string(), Value::from(identical)),
            (
                "pagesWithDifferences".to_string(),
                Value::List(differing.iter().map(|(page, percent)| Value::Map(vec![("page".to_string(), Value::from(*page)), ("changedPercent".to_string(), Value::from(*percent))])).collect()),
            ),
            ("pages".to_string(), Value::from(pairs)),
        ];
        Ok(Found { headings, stats, old_marks: Vec::new(), new_marks: Vec::new(), overlays, pairs })
    }
}

/// What a report is written with.
struct Report {
    document: Document,
    tree: ObjectId,
    pages: Vec<ObjectId>,
    states: States,
    inked: Inked,
    /// What the two files say about their layers, where they have any.
    layers: Option<Dictionary>,
}

impl Report {
    fn page(&mut self, width: f64, height: f64, names: Names, drawing: String) {
        let content = self.document.add_object(paint::stream(Dictionary::new(), drawing.into_bytes()));
        let page = self.document.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => self.tree,
            "MediaBox" => vec![real(0.0), real(0.0), real(width), real(height)],
            "Resources" => names.into_resources(),
            "Contents" => content,
        });
        self.pages.push(page);
    }

    /// One line of text; `top` is how far its baseline lies below the top of a page of `height`.
    fn line(&mut self, letters: &Letters, names: &mut Names, face: Face, text: &str, size: f64, left: f64, top: f64, height: f64, colour: [f64; 3]) -> Outcome<String> {
        let (index, fonts) = letters.fonts(face).ok_or_else(|| EngineError::internal("a face of the report was not announced"))?;
        Ok(format!("{}BT\n{}ET\n", paint::fill_colour(colour), paint::text_line(&mut self.document, names, fonts, self.inked.of(index), text, size, left, height - top)?))
    }

    /// The first page: what was compared and what was found.
    fn summary(&mut self, letters: &Letters, headings: &[Heading]) -> Outcome<()> {
        const INK: [f64; 3] = [0.1, 0.1, 0.15];
        const LEGEND: [f64; 3] = [0.25, 0.25, 0.3];
        const WIDEST: f64 = 480.0;
        let (width, height) = PAPER;
        let mut names = Names::own();
        let mut drawing = String::new();
        let mut top = 80.0;
        for (text, size, strong) in headings {
            if top > 800.0 {
                break;
            }
            if !text.is_empty() {
                let face = if *strong { STRONG } else { REGULAR };
                let fonts = letters.fonts(face).ok_or_else(|| EngineError::internal("a face of the report was not announced"))?.1;
                // A line that is too wide loses its end, a few letters at a time.
                let mut shown = text.clone();
                while !shown.is_empty() && fonts.width(&shown, *size) > WIDEST {
                    let keep = shown.chars().count().saturating_sub(6).max(1);
                    shown = shown.chars().take(keep).collect::<String>().trim_end().to_string();
                    shown.push('…');
                    if keep == 1 {
                        break;
                    }
                }
                drawing.push_str(&self.line(letters, &mut names, face, &shown, *size, 56.0, top, height, INK)?);
            }
            top += size * 1.6;
        }
        // What the colours mean.
        for (left, colour, text) in [(56.0, REMOVED, "Removed or changed in the old version"), (300.0, ADDED, "Added or changed in the new version")] {
            let see_through = self.states.apply(&mut self.document, &mut names, 0.5, false)?;
            drawing.push_str(&format!("q\n{see_through}{}{}f\nQ\n", paint::fill_colour(colour), paint::rect_path(&Rect { x0: left, y0: height - 774.0, x1: left + 14.0, y1: height - 760.0 })));
            drawing.push_str(&self.line(letters, &mut names, REGULAR, text, 10.0, left + 22.0, 771.0, height, LEGEND)?);
        }
        self.page(width, height, names, drawing);
        Ok(())
    }

    fn finish(mut self, cx: &mut Context, title: &str) -> Document {
        self.document.objects.insert(
            self.tree,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => self.pages.iter().map(|&page| Object::Reference(page)).collect::<Vec<_>>(),
                "Count" => self.pages.len() as i64,
            }),
        );
        let mut catalog = dictionary! { "Type" => "Catalog", "Pages" => self.tree };
        if let Some(layers) = self.layers.take() {
            catalog.set("OCProperties", layers);
        }
        let catalog = self.document.add_object(catalog);
        let details = self.document.add_object(dictionary! { "Title" => text_string(title) });
        self.document.trailer.set("Root", catalog);
        self.document.trailer.set("Info", details);
        self.document.trailer.set("ID", new_file_id(&mut cx.env));
        self.document
    }
}

/// A page of a document that was taken over into the report, as something the report can draw:
/// what the page drew, with the names it used and the part of it a reader shows.
fn page_as_form(document: &mut Document, page: ObjectId) -> Outcome<(ObjectId, Rect)> {
    let shown = crop_box(document, page);
    let drawing = page_bytes(document, page).unwrap_or_default();
    let entries = document.get_dictionary(page).map_err(EngineError::internal)?.clone();
    let mut head = dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => shown.to_object() };
    for key in ["Resources", "Group"] {
        if let Ok(value) = entries.get(key.as_bytes()) {
            head.set(key, value.clone());
        }
    }
    let form = document.add_object(paint::stream(head, drawing));
    // The page itself is not a page of the report; what only it pointed to goes with it.
    document.objects.remove(&page);
    Ok((form, shown))
}

/// The entry under which what a file says about its layers travels into the report.
const LAYERS: &str = "PaperloomLayers";

/// What a file says about its layers - which there are, which are switched off - stands in its
/// catalog, and the catalog does not come along into the report. It is put into an object of its
/// own that does, with the numbers in it kept right. True when the file has layers.
fn hold_layers(source: &mut Document) -> bool {
    let stated = match source.catalog().ok().and_then(|catalog| catalog.get(b"OCProperties").ok()) {
        Some(Object::Reference(id)) => source.get_object(*id).ok().cloned(),
        Some(other) => Some(other.clone()),
        None => None,
    };
    let Some(Object::Dictionary(stated)) = stated else { return false };
    let held = source.add_object(dictionary! { LAYERS => stated });
    // Numbers are only kept right in what the file's first entry leads to.
    source.trailer.set(LAYERS, held);
    true
}

/// ... and taken out of that object again, once the file is part of the report.
fn held_layers(document: &mut Document) -> Option<Dictionary> {
    // The object was the last of its file.
    let id = document.objects.iter().rev().find(|(_, object)| object.as_dict().is_ok_and(|entries| entries.has(LAYERS.as_bytes()))).map(|(id, _)| *id)?;
    match document.objects.remove(&id)?.as_dict_mut().ok()?.remove(LAYERS.as_bytes())? {
        Object::Dictionary(stated) => Some(stated),
        _ => None,
    }
}

/// What both files say about their layers, as the one statement of the report: every layer of
/// both, and switched off those that their file does not show. A sheet of the report then shows
/// a page as its file shows it - without it, a reader would show the hidden layers too.
fn join_layers(document: &Document, stated: &[Dictionary]) -> Option<Dictionary> {
    fn entry<'a>(document: &'a Document, entries: &'a Dictionary, key: &[u8]) -> Option<&'a Object> {
        match entries.get(key).ok()? {
            Object::Reference(id) => document.get_object(*id).ok(),
            other => Some(other),
        }
    }
    fn list(value: Option<&Object>) -> Vec<Object> {
        value.and_then(|value| value.as_array().ok()).map(|items| items.iter().filter(|item| matches!(item, Object::Reference(_))).cloned().collect()).unwrap_or_default()
    }
    let mut all = Vec::new();
    let mut hidden = Vec::new();
    for layers in stated {
        let of_file = list(entry(document, layers, b"OCGs"));
        if let Some(usual) = entry(document, layers, b"D").and_then(|value| value.as_dict().ok()) {
            // A file either names the layers that are off, or says that all are off but those it names.
            if entry(document, usual, b"BaseState").and_then(|value| value.as_name().ok()) == Some(&b"OFF"[..]) {
                let shown = list(entry(document, usual, b"ON"));
                hidden.extend(of_file.iter().filter(|layer| !shown.contains(layer)).cloned());
            } else {
                hidden.extend(list(entry(document, usual, b"OFF")));
            }
        }
        all.extend(of_file);
    }
    if all.is_empty() {
        return None;
    }
    Some(dictionary! { "OCGs" => all, "D" => dictionary! { "OFF" => hidden } })
}

impl Compare {
    /// The report of a comparison by text: its first page, then every pair of pages side by side.
    fn text_report(&mut self, cx: &mut Context, found: &Found) -> Outcome<Document> {
        const GAP: f64 = 18.0;
        const HEAD: f64 = 34.0;
        const GROUND: [f64; 3] = [0.93, 0.94, 0.96];
        const FRAME: [f64; 3] = [0.75, 0.77, 0.82];
        const CAPTION: [f64; 3] = [0.3, 0.32, 0.4];

        let mut document = Document::with_version("1.7");
        let tree = document.new_object_id();
        let mut next_id = document.max_id + 1;
        // The pages of both documents come into the report as things it can draw.
        let mut forms: Vec<Vec<(ObjectId, Rect)>> = Vec::new();
        let mut layers: Vec<Dictionary> = Vec::new();
        for version in &mut self.versions {
            // The file as the renderer holds it has served.
            let opened = version.opened.take().ok_or_else(|| EngineError::internal("the document was not kept open"))?;
            let mut source = opened.document;
            let mut shared = Shared::default();
            for &page in &opened.pages {
                make_upright(&mut source, &mut shared, page)?;
            }
            let layered = hold_layers(&mut source);
            let pages = take_over(&mut document, &mut next_id, source, &mut Forms::default())?;
            if layered {
                layers.extend(held_layers(&mut document));
            }
            let mut drawn = Vec::with_capacity(pages.len());
            for page in pages {
                drawn.push(page_as_form(&mut document, page)?);
            }
            forms.push(drawn);
            // What was just added has numbers after those of the file it came from: the next file
            // starts after them. (Without this line its first objects took the numbers of these
            // pages, and a page of the old version was missing from the report.)
            next_id = document.max_id + 1;
        }
        document.max_id = document.max_id.max(next_id.saturating_sub(1));

        let layers = join_layers(&document, &layers);
        let mut report = Report { document, tree, pages: Vec::new(), states: States::default(), inked: Inked::default(), layers };
        report.summary(&self.letters, &found.headings)?;
        for index in 0..found.pairs {
            let left = forms[0].get(index).copied();
            let right = forms[1].get(index).copied();
            let left_size = left.or(right).map_or(PAPER, |(_, shown)| (shown.width(), shown.height()));
            let right_size = right.map_or(left_size, |(_, shown)| (shown.width(), shown.height()));
            let width = left_size.0 + right_size.0 + GAP * 3.0;
            let height = left_size.1.max(right_size.1) + HEAD + GAP;
            let mut names = Names::own();
            let mut drawing = format!("{}{}f\n", paint::fill_colour(GROUND), paint::rect_path(&Rect { x0: 0.0, y0: 0.0, x1: width, y1: height }));
            let sides = [(GAP, left_size, left, "Old", &found.old_marks, REMOVED), (GAP * 2.0 + left_size.0, right_size, right, "New", &found.new_marks, ADDED)];
            for (x, size, form, label, marks, colour) in sides {
                // The sheet: white, with a thin line around it.
                let sheet = Rect { x0: x, y0: height - HEAD - size.1, x1: x + size.0, y1: height - HEAD };
                drawing.push_str(&format!("{}{}0.5 w\n{}B\n", paint::fill_colour([1.0; 3]), paint::stroke_colour(FRAME), paint::rect_path(&sheet)));
                let caption = match form {
                    Some((form, shown)) => {
                        let name = names.name(&mut report.document, "XObject", "PlFm", form)?;
                        // A page takes for granted that it starts with black ink and plain lines.
                        drawing.push_str(&format!("q\n{}W n\n0 g 0 G 1 w 0 J 0 j 10 M [] 0 d\n1 0 0 1 {} {} cm\n/{name} Do\nQ\n", paint::rect_path(&sheet), n(sheet.x0 - shown.x0), n(sheet.y0 - shown.y0)));
                        format!("{label} - page {}", index + 1)
                    }
                    None => format!("{label} - no page {}", index + 1),
                };
                let here: Vec<&Marked> = marks.iter().filter(|marked| marked.page == index).collect();
                if !here.is_empty() && form.is_some() {
                    let see_through = report.states.apply(&mut report.document, &mut names, 0.32, false)?;
                    drawing.push_str(&format!("q\n{see_through}{}", paint::fill_colour(colour)));
                    for marked in here {
                        // A place of the page as it is shown, from its top left corner, on the sheet.
                        let area = Rect { x0: sheet.x0 + marked.area.x0 - 1.0, y0: sheet.y1 - marked.area.y1 - 1.0, x1: sheet.x0 + marked.area.x1 + 1.0, y1: sheet.y1 - marked.area.y0 + 1.0 };
                        drawing.push_str(&paint::rect_path(&area));
                    }
                    drawing.push_str("f\nQ\n");
                }
                drawing.push_str(&report.line(&self.letters, &mut names, REGULAR, &caption, 10.0, sheet.x0, 22.0, height, CAPTION)?);
            }
            report.page(width, height, names, drawing);
            cx.progress(0.4 + 0.5 * (index + 1) as f64 / found.pairs as f64, &format!("Building report page {} of {}", index + 1, found.pairs));
        }
        let title = format!("Comparison of {} and {}", self.versions[0].name, self.versions[1].name);
        Ok(report.finish(cx, &title))
    }

    /// The report of a comparison by looking: its first page, then every pair of pages as one picture.
    fn picture_report(&mut self, cx: &mut Context, found: &mut Found) -> Outcome<Document> {
        let mut document = Document::with_version("1.7");
        let tree = document.new_object_id();
        let mut report = Report { document, tree, pages: Vec::new(), states: States::default(), inked: Inked::default(), layers: None };
        report.summary(&self.letters, &found.headings)?;
        for overlay in found.overlays.drain(..) {
            let head = dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => i64::from(overlay.width),
                "Height" => i64::from(overlay.height),
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "Filter" => "FlateDecode",
            };
            let picture = report.document.add_object(Stream::new(head, overlay.packed).with_compression(false));
            let mut names = Names::own();
            let name = names.name(&mut report.document, "XObject", "PlIm", picture)?;
            report.page(overlay.size.0, overlay.size.1, names, format!("q {} 0 0 {} 0 0 cm /{name} Do Q", n(overlay.size.0), n(overlay.size.1)));
        }
        let title = format!("Comparison of {} and {}", self.versions[0].name, self.versions[1].name);
        Ok(report.finish(cx, &title))
    }
}

impl Tool for Compare {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        if self.versions.len() >= 2 {
            return Err(two_files());
        }
        let index = self.versions.len();
        let (seen, opened) = doc::open_both(cx, input, index, self.mode == Mode::Text)?;
        self.versions.push(Version { name: seen.name.clone(), seen, opened });
        if self.versions.len() < 2 {
            return Ok(());
        }
        if self.versions.iter().any(|version| version.seen.page_count() > MAX_PAGES) {
            return Err(EngineError::new("LIMIT_EXCEEDED", format!("Compare supports documents of up to {MAX_PAGES} pages.")));
        }
        let found = match self.mode {
            Mode::Text => self.compare_text(cx)?,
            Mode::Overlay => self.compare_pictures(cx)?,
        };
        // What the report says in words is known now, and with it the letters it needs.
        for (text, _, strong) in &found.headings {
            self.letters.add(if *strong { STRONG } else { REGULAR }, text);
        }
        self.letters.add(REGULAR, "Removed or changed in the old version Added or changed in the new version Old New - no page 0123456789…");
        self.found = Some(found);
        Ok(())
    }

    fn font_wanted(&self) -> Option<(&'static str, String)> {
        self.found.as_ref().and_then(|_| self.letters.wanted())
    }

    fn font(&mut self, font: Option<ExtraFont>) {
        self.letters.font(font);
    }

    fn next(&mut self, cx: &mut Context) -> Outcome<Option<Draft>> {
        let Some(mut found) = self.found.take() else { return Ok(None) };
        cx.progress(0.9, "Writing the report");
        let document = match self.mode {
            Mode::Text => {
                // Reading is done: the files as the renderer holds them go before the report is put together.
                let report = self.text_report(cx, &found)?;
                self.versions.clear();
                report
            }
            Mode::Overlay => {
                let report = self.picture_report(cx, &mut found)?;
                self.versions.clear();
                report
            }
        };
        self.stats = std::mem::take(&mut found.stats);
        self.written = true;
        Ok(Some(Draft::new("comparison-report.pdf".to_string(), document, found.pairs + 1)))
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if !self.written {
            return Err(two_files());
        }
        Ok(std::mem::take(&mut self.stats))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_texts_end_in_three_dots() {
        assert_eq!(clip("short", 10), "short");
        assert_eq!(clip("exactly ten", 11), "exactly ten");
        assert_eq!(clip("a little longer", 9), "a little…");
        assert_eq!(clip("größer als", 6).chars().count(), 6);
    }

    #[test]
    fn the_date_of_a_job_is_made_readable() {
        assert_eq!(readable_date("D:20261203142500+05'30'").as_deref(), Some("2026-12-03 14:25"));
        assert_eq!(readable_date("D:20261203"), None);
        assert_eq!(readable_date("yesterday"), None);
        assert_eq!(readable_date(""), None);
    }
}
