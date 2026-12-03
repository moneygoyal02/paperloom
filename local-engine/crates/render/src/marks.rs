//! The editor's tools, for the jobs that have marks which follow the text of the pages.
//!
//! The tools themselves are another crate's (`paperloom_edit`): they place what a visitor put
//! on the pages and know nothing of what the pages show. Where a mark has to hug the lines of
//! the text, or a phrase has to be found, they ask - and this crate, which reads pages, answers.

use hayro::hayro_interpret::{InterpreterCache, InterpreterSettings, RenderContent};
use paperloom_core::options::Options;
use paperloom_core::pdf::compress_plain_streams;
use paperloom_core::session::{Context, Draft, Picture, Tool};
use paperloom_core::text::ExtraFont;
use paperloom_core::tools::{one_file_only, File};
use paperloom_core::{stem, EngineError, InputFile, Outcome, Value};
use paperloom_core::lopdf::{Document, ObjectId};
use paperloom_edit::marks::{Area, Glyph, Reader, TextLine};
use paperloom_edit::place::Edit;

use crate::doc::{self, Round, Seen, Watch};
use crate::redact::{forget_structure, pictured_note, Mark, Redactor};
use crate::text;

/// Reads the text of the pages of one file, as the file came.
struct PageReader {
    seen: Seen,
    settings: InterpreterSettings,
    /// What has been read since the renderer last let go of what it keeps.
    round: Round,
    /// Takes out what the eraser was drawn over.
    redactor: Redactor,
}

impl PageReader {
    fn new(seen: Seen) -> Self {
        let mut settings = Watch::new().settings;
        // The text of the page itself: what annotations show is not text to be marked.
        settings.render_content = RenderContent::PAGE;
        Self { seen, settings, round: Round::default(), redactor: Redactor::new() }
    }
}

impl Reader for PageReader {
    fn lines(&mut self, page: usize) -> Outcome<Vec<TextLine>> {
        if self.round.is_over() {
            self.seen.forget();
            self.round = Round::default();
        }
        let read = {
            let cache = InterpreterCache::new();
            text::read(self.seen.page(page)?, &cache, &self.settings)
        };
        self.round.read(&self.seen, page);
        Ok(read
            .blocks
            .into_iter()
            .flat_map(|block| block.lines)
            .map(|line| TextLine {
                direction: (line.direction.x, line.direction.y),
                glyphs: line.chars.into_iter().map(|read| Glyph { character: read.character, origin: (read.origin.x, read.origin.y), end: (read.end.x, read.end.y), size: read.size }).collect(),
            })
            .collect())
    }

    fn erase(&mut self, cx: &mut Context, document: &mut Document, index: usize, page: ObjectId, areas: &[Area], strict: bool) -> Outcome<()> {
        let before = self.redactor.read(&self.seen, index)?;
        let marks: Vec<Mark> = areas.iter().map(|area| Mark::of_box(area.left, area.top, area.right, area.bottom, area.fill)).collect();
        self.redactor.take_out(cx, &self.seen, document, index, page, &marks, before, strict)?;
        // Checked at once: what the job puts on the page afterwards is not part of what is checked.
        self.redactor.check(cx, &self.seen, document, None)
    }
}

/// A tool of the editor that reads the pages it works on.
pub struct EditSeen {
    edit: Edit,
    files: usize,
    due: Option<Draft>,
}

impl EditSeen {
    pub fn new(tool: &str, options: &Options) -> Outcome<Self> {
        Ok(Self { edit: Edit::new(tool, options)?, files: 0, due: None })
    }
}

impl Tool for EditSeen {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        if self.files > 0 {
            return Err(one_file_only());
        }
        self.files += 1;
        // The file is open twice: for the renderer, which reads its text, and for the core,
        // which changes it. Page `n` of the one is page `n` of the other.
        let (seen, opened) = doc::open_both(cx, input, 0, true)?;
        let mut opened = opened.ok_or_else(|| EngineError::internal("the document was not kept open"))?;
        compress_plain_streams(&mut opened.document);
        let mut file = File { name: seen.name.clone(), index: 0, opened };
        let pages = file.page_count();
        let mut reader = PageReader::new(seen);
        let changed = self.edit.change(cx, &mut file, Some(&mut reader))?;
        reader.redactor.forget_unused(file.document());
        if reader.redactor.text_changed {
            forget_structure(file.document());
        }
        if let Some(note) = pictured_note(&reader.redactor.pictured) {
            cx.note(note);
        }
        // The file as the renderer holds it has served; it goes before the result is written.
        drop(reader);
        if let Some(extra) = changed {
            let seal = cx.keep(&file.opened);
            self.due = Some(Draft { name: format!("{}{}.pdf", stem(&file.name), self.edit.suffix()), document: file.opened.document, pages, extra, seal });
        }
        Ok(())
    }

    fn asset(&mut self, _cx: &mut Context, key: &str, name: &str, picture: Picture) -> Outcome<()> {
        self.edit.asset(key, name, picture)
    }

    fn font_wanted(&self) -> Option<(&'static str, String)> {
        self.edit.font_wanted()
    }

    fn font(&mut self, font: Option<ExtraFont>) {
        self.edit.font(font);
    }

    fn next(&mut self, _cx: &mut Context) -> Outcome<Option<Draft>> {
        Ok(self.due.take())
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(one_file_only());
        }
        Ok(self.edit.end())
    }
}
