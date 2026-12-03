//! PDF to TXT: the text of a PDF as a plain text file.

use hayro::hayro_interpret::InterpreterCache;
use paperloom_core::options::{find, opt_bool, opt_str, Options};
use paperloom_core::pages::parse_pages;
use paperloom_core::session::{Context, Draft, Made, Tool};
use paperloom_core::{stem, EngineError, InputFile, Outcome, Value};

use crate::doc::{self, Round};
use crate::given;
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
    pages: Option<Value>,
    files: usize,
    due: Option<Made>,
    /// Of the file that was read last, as the engine this one replaces reports them.
    characters: usize,
}

impl ToText {
    pub fn new(options: &Options) -> Outcome<Self> {
        let reading_order = opt_str(options, "order", "reading", Some(&["reading", "raw"]), 20)? == "reading";
        let between = match opt_str(options, "pageBreaks", "marker", Some(&["none", "marker", "formfeed"]), 20)?.as_str() {
            "none" => Between::Nothing,
            "formfeed" => Between::FormFeed,
            _ => Between::Marker,
        };
        if opt_bool(options, "ocr", false) {
            // Recognising the text of scanned pages is done by a helper of its own, outside this engine.
            return Err(EngineError::new("TOOL_UNAVAILABLE", "Text recognition (OCR) is not available here. Turn off OCR to convert the selectable text only.").with("requires", "ocr"));
        }
        Ok(Self { reading_order, between, pages: find(options, "pages").cloned(), files: 0, due: None, characters: 0 })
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
        let mut sequence = 0;
        while sequence < targets.len() {
            // What the renderer learns about the fonts serves for one round of pages; then it
            // lets go of it, and of the pages it has read.
            let cache = InterpreterCache::new();
            let mut round = Round::default();
            while sequence < targets.len() && !round.is_over() {
                let target = targets[sequence];
                let page = read(seen.page(target)?, &cache, &watch.settings).plain(self.reading_order);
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
        watch.tell(cx, &seen.name, "the text");
        if characters == 0 {
            return Err(EngineError::new("NO_TEXT", format!("“{}” has no selectable text - it looks like a scanned document.", seen.name)).with("file", seen.name.as_str()));
        }
        self.characters = characters;
        self.due = Some(
            Made::new(format!("{}.txt", stem(&seen.name)), TEXT_MIME, text.into_bytes()).with("pages", targets.len()).with("characters", characters).with("ocrPages", 0usize),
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
            ("ocrPages".to_string(), Value::from(0usize)),
            ("files".to_string(), Value::from(self.files)),
        ])
    }
}
