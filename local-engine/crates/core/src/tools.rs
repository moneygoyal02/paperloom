//! The tools by name, and what tools of the same shape have in common.

use lopdf::Document;

use crate::error::{EngineError, Outcome};
use crate::options::Options;
use crate::pdf::{compress_plain_streams, open_pdf, OpenedPdf};
use crate::seal::Seal;
use crate::session::{Context, Draft, Picture, Tool};
use crate::text::ExtraFont;
use crate::{stem, InputFile, Value};

/// The tool with this name, with its options read and checked.
pub fn create(tool: &str, options: &Options, cx: &mut Context) -> Outcome<Box<dyn Tool>> {
    Ok(match tool {
        "merge-pdf" => Box::new(crate::merge::Merge::new(options)),
        "protect-pdf" => per_file(crate::protect::Protect::new(options)?),
        "jpg-to-pdf" | "png-to-pdf" => Box::new(crate::images::Images::new(options)?),
        "remove-metadata" => per_file(crate::metadata::RemoveMetadata::new(options)),
        "rotate-pdf" => per_file(crate::rotate::Rotate::new(options)?),
        "unlock-pdf" => per_file(crate::unlock::Unlock::default()),
        "change-permissions" => per_file(crate::unlock::ChangePermissions::new(options)?),
        "remove-pages" => single_file(crate::select::RemovePages::new(options)),
        "extract-pages" => Box::new(crate::select::ExtractPages::new(options)),
        "organize-pdf" => Box::new(crate::select::Organize::new(options)?),
        "split-pdf" => Box::new(crate::split::Split::new(options)?),
        "crop-pdf" => single_file(crate::crop::Crop::new(options)?),
        "repair-pdf" => Box::new(crate::repair::Repair::default()),
        "add-page-numbers" => per_file(crate::stamp::PageNumbers::new(options, cx)?),
        "add-watermark" => per_file(crate::stamp::Watermark::new(options)?),
        other => return Err(EngineError::invalid(format!("Unknown tool “{other}”."))),
    })
}

/// The answer for a file that cannot be used as what it was given for.
pub fn unusable_asset(key: &str, name: &str) -> EngineError {
    match key {
        "watermark" => EngineError::new("UNSUPPORTED_FILE", format!("“{name}” is not an image that can be used as a watermark.")),
        _ => EngineError::new("UNSUPPORTED_FILE", format!("“{name}” cannot be used here.")),
    }
}

/// What a tool that turns every file into one result has to say about a file.
pub trait Each {
    /// What is put after the name of the file: `report.pdf` becomes `report-rotated.pdf`.
    fn suffix(&self) -> &'static str;

    /// Change the document. The answer is what is known about the result, or `None` when this
    /// file gives no result at all.
    fn change(&mut self, cx: &mut Context, file: &mut File) -> Outcome<Option<Vec<(String, Value)>>>;

    /// How the result is protected. Unless a tool says otherwise, as its source was.
    fn seal(&mut self, cx: &mut Context, file: &File) -> Outcome<Option<Seal>> {
        Ok(cx.keep(&file.opened))
    }

    /// Take a file that is used, not worked on.
    fn asset(&mut self, _cx: &mut Context, key: &str, name: &str, _picture: Picture) -> Outcome<()> {
        Err(unusable_asset(key, name))
    }

    /// See `Tool::font_wanted`.
    fn font_wanted(&self) -> Option<(&'static str, String)> {
        None
    }

    /// See `Tool::font`.
    fn font(&mut self, _font: Option<ExtraFont>) {}

    /// The statistics of the job, when `files` files have been worked on.
    fn end(&mut self, cx: &mut Context, files: usize) -> Outcome<Vec<(String, Value)>>;
}

/// A file that was opened, on its way to becoming a result.
pub struct File {
    pub name: String,
    /// Its place among the files of the job, counted from 0.
    pub index: usize,
    pub opened: OpenedPdf,
}

impl File {
    pub fn document(&mut self) -> &mut Document {
        &mut self.opened.document
    }

    pub fn page_count(&self) -> usize {
        self.opened.pages.len()
    }
}

/// Open one file of a job: with its password, with the answers a visitor needs when it cannot be
/// opened, and with every stream that was stored without compression compressed.
pub fn open(cx: &mut Context, input: InputFile, index: usize) -> Outcome<File> {
    let mut opened = open_pdf(&input, index)?;
    let name = input.name;
    drop(input.bytes);
    cx.opened(&name, &opened);
    compress_plain_streams(&mut opened.document);
    Ok(File { name, index, opened })
}

struct PerFile<T: Each> {
    each: T,
    due: Option<Draft>,
    files: usize,
    /// When a tool takes one file only.
    single: bool,
}

/// A tool that makes one result for every file it is given.
pub fn per_file<T: Each + 'static>(each: T) -> Box<dyn Tool> {
    Box::new(PerFile { each, due: None, files: 0, single: false })
}

/// A tool that works on exactly one file.
pub fn single_file<T: Each + 'static>(each: T) -> Box<dyn Tool> {
    Box::new(PerFile { each, due: None, files: 0, single: true })
}

pub fn one_file_only() -> EngineError {
    EngineError::invalid("This tool works on exactly one file at a time.")
}

impl<T: Each> Tool for PerFile<T> {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        if self.single && self.files > 0 {
            return Err(one_file_only());
        }
        let mut file = open(cx, input, self.files)?;
        self.files += 1;
        let pages = file.page_count();
        if let Some(extra) = self.each.change(cx, &mut file)? {
            let seal = self.each.seal(cx, &file)?;
            // The tool may have changed the number of pages.
            let pages = extra.iter().find(|(key, _)| key == "pages").and_then(|(_, value)| if let Value::Int(count) = value { Some(*count as usize) } else { None }).unwrap_or(pages);
            let extra = extra.into_iter().filter(|(key, _)| key != "pages").collect();
            self.due = Some(Draft { name: format!("{}{}.pdf", stem(&file.name), self.each.suffix()), document: file.opened.document, pages, extra, seal });
        }
        Ok(())
    }

    fn asset(&mut self, cx: &mut Context, key: &str, name: &str, picture: Picture) -> Outcome<()> {
        self.each.asset(cx, key, name, picture)
    }

    fn font_wanted(&self) -> Option<(&'static str, String)> {
        self.each.font_wanted()
    }

    fn font(&mut self, font: Option<ExtraFont>) {
        self.each.font(font);
    }

    fn next(&mut self, _cx: &mut Context) -> Outcome<Option<Draft>> {
        Ok(self.due.take())
    }

    fn end(&mut self, cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(if self.single { one_file_only() } else { EngineError::invalid("Add at least one PDF file.") });
        }
        self.each.end(cx, self.files)
    }
}
