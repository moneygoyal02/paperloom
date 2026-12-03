//! PDF to TXT: the text of a PDF as a plain text file.

use hayro::hayro_interpret::InterpreterCache;
use paperloom_core::options::{find, opt_bool, opt_str, Options};
use paperloom_core::pages::parse_pages;
use paperloom_core::session::{Context, Draft, Made, Tool};
use paperloom_core::{stem, EngineError, InputFile, Outcome, Value};

use crate::doc::{self, Round};
use crate::draw::Canvas;
use crate::given;
use crate::ocr;
use crate::text::read;

pub const TEXT_MIME: &str = "text/plain";

#[derive(Clone, Copy, PartialEq)]
enum Between {
    Nothing,
    Marker,
    FormFeed,
}

pub struct ToText {
    reading_order: bool,
    between: Between,
    /// Pages without text of their own - scans, photographs - are read from their picture.
    recognise: bool,
    pages: Option<Value>,
    files: usize,
    due: Option<Made>,
    /// Of the file that was read last, as the engine this one replaces reports them.
    characters: usize,
    recognised: usize,
}

impl ToText {
    pub fn new(options: &Options) -> Outcome<Self> {
        let reading_order = opt_str(options, "order", "reading", Some(&["reading", "raw"]), 20)? == "reading";
        let between = match opt_str(options, "pageBreaks", "marker", Some(&["none", "marker", "formfeed"]), 20)?.as_str() {
            "none" => Between::Nothing,
            "formfeed" => Between::FormFeed,
            _ => Between::Marker,
        };
        // Recognising is done by a reader outside this engine (`ocr.rs`), which is asked for
        // when the first page needs it: a file whose pages all have their text never does.
        let recognise = opt_bool(options, "ocr", false);
        Ok(Self { reading_order, between, recognise, pages: find(options, "pages").cloned(), files: 0, due: None, characters: 0, recognised: 0 })
    }
}

impl Tool for ToText {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        let index = self.files;
        self.files += 1;
        let mut seen = doc::open(cx, input, index)?;
        let count = seen.page_count();
        let all = Value::from("all");
        let wanted = self.pages.as_ref().filter(|value| given(Some(value))).unwrap_or(&all);
        let targets = parse_pages(Some(wanted), count, "pages")?;

        let watch = doc::Watch::new();
        let files = cx.expected.max(index + 1) as f64;
        // The file as it will be: the pages one after the other, with an empty line between
        // them unless they are parted by a form feed.
        let mut text = String::new();
        let mut characters = 0;
        let mut recognised = 0;
        let mut canvas = Canvas::new();
        let mut sequence = 0;
        while sequence < targets.len() {
            // What the renderer learns about the fonts serves for one round of pages; then it
            // lets go of it, and of the pages it has read.
            let cache = InterpreterCache::new();
            let mut round = Round::default();
            while sequence < targets.len() && !round.is_over() {
                let target = targets[sequence];
                let mut page = read(seen.page(target)?, &cache, &watch.settings).plain(self.reading_order);
                if self.recognise && page.trim().is_empty() {
                    cx.progress((index as f64 + 0.95 * sequence as f64 / targets.len() as f64) / files, &format!("Recognising the text of page {} of {}", sequence + 1, targets.len()));
                    page = ocr::recognise(seen.page(target)?, &watch.settings, &mut canvas, target + 1, &seen.name)?;
                    recognised += 1;
                }
                let page = page.trim_matches('\n');
                characters += page.trim().chars().count();
                if sequence > 0 && self.between != Between::FormFeed {
                    text.push('\n');
                }
                match self.between {
                    Between::Marker => {
                        text.push_str(&format!("--- Page {} ---\n", target + 1));
                        text.push_str(page);
                        text.push('\n');
                    }
                    Between::FormFeed => {
                        text.push_str(page);
                        text.push_str("\n\u{c}");
                    }
                    Between::Nothing => {
                        text.push_str(page);
                        text.push('\n');
                    }
                }
                round.read(&seen, target);
                sequence += 1;
                cx.progress((index as f64 + 0.95 * sequence as f64 / targets.len() as f64) / files, &format!("Reading page {} of {}", sequence, targets.len()));
            }
            drop(cache);
            seen.forget();
        }
        drop(canvas);
        watch.tell(cx, &seen.name, "the text");
        if characters == 0 {
            // Where the pictures of pages can be read, that is what helps.
            let hint = if !self.recognise && ocr::offered() { " Turn on OCR to read scanned pages." } else { "" };
            return Err(EngineError::new("NO_TEXT", format!("“{}” has no selectable text - it looks like a scanned document.{hint}", seen.name)).with("file", seen.name.as_str()));
        }
        self.characters = characters;
        self.recognised = recognised;
        self.due = Some(
            Made::new(format!("{}.txt", stem(&seen.name)), TEXT_MIME, text.into_bytes()).with("pages", targets.len()).with("characters", characters).with("ocrPages", recognised),
        );
        Ok(())
    }

    fn next(&mut self, _cx: &mut Context) -> Outcome<Option<Draft>> {
        Ok(None)
    }

    fn next_file(&mut self, _cx: &mut Context) -> Outcome<Option<Made>> {
        Ok(self.due.take())
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(EngineError::invalid("Add at least one PDF file."));
        }
        Ok(vec![
            ("characters".to_string(), Value::from(self.characters)),
            ("ocrPages".to_string(), Value::from(self.recognised)),
            ("files".to_string(), Value::from(self.files)),
        ])
    }
}
