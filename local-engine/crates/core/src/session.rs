//! One job from its first file to its last result.
//!
//! Every tool is driven the same way, in a browser worker and by the command-line runner:
//!
//! 1. the files are added one at a time (`add`, or `picture` for a picture);
//! 2. after each file, and once more after `complete`, the results that are due are written:
//!    `next` prepares one, `write` hands it to a receiver piece by piece;
//! 3. `finish` gives the statistics and notes.
//!
//! A tool that makes one result for each file therefore never holds more than the file it is
//! working on, and a result is never held at all: it goes to its receiver while it is written.
//! What has to outlive a file - the names and facts of the results, the notes - is kept in one
//! list that has its room before the file is read (`kept.rs` says why that matters).
//!
//! Between `next` and `write` the caller may encrypt the large streams of a protected result
//! itself (`bulk_*`); see `seal.rs`.

use lopdf::Document;

use crate::crypt::BLOCK_SIZE;
use crate::error::{EngineError, Outcome};
use crate::host::Env;
use crate::images::RasterFrame;
use crate::kept::{self, Kept, Kind};
use crate::options::Options;
use crate::pdf::{repaired_note, save_pdf, tidy, Lock, OpenedPdf, Sink};
use crate::seal::{keep_protection, seal, Seal, Sealed};
use crate::text::ExtraFont;
use crate::value::Value;
use crate::{unique_name, InputFile, PDF_MIME};

/// A file that was handed to its receiver: what is known about it.
pub struct OutputInfo {
    pub name: String,
    pub mime: String,
    pub size: usize,
    /// Facts about this file, such as its number of pages.
    pub extra: Vec<(String, Value)>,
}

/// Everything a finished job gives back, apart from the files themselves.
pub struct JobResult {
    pub outputs: Vec<OutputInfo>,
    pub stats: Vec<(String, Value)>,
    pub notes: Vec<String>,
}

/// A result that is ready to be written.
pub struct Draft {
    /// The name the file should get; a second file of the same name is renamed.
    pub name: String,
    pub document: Document,
    pub pages: usize,
    pub extra: Vec<(String, Value)>,
    /// How the file is protected; `None` for a file anybody can open and change.
    pub seal: Option<Seal>,
}

impl Draft {
    pub fn new(name: String, document: Document, pages: usize) -> Self {
        Self { name, document, pages, extra: Vec::new(), seal: None }
    }

    pub fn with(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.extra.push((key.to_string(), value.into()));
        self
    }
}

/// A result that is not a PDF - the picture of a page, a text file - with its bytes as they are.
pub struct Made {
    /// The name the file should get; a second file of the same name is renamed.
    pub name: String,
    pub mime: &'static str,
    pub bytes: Vec<u8>,
    /// Facts about this file, such as the page it shows.
    pub extra: Vec<(String, Value)>,
}

impl Made {
    pub fn new(name: String, mime: &'static str, bytes: Vec<u8>) -> Self {
        Self { name, mime, bytes, extra: Vec::new() }
    }

    pub fn with(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.extra.push((key.to_string(), value.into()));
        self
    }
}

/// A picture as it reaches a tool: a JPEG file as it is, or pixels from the decoder module.
pub enum Picture {
    Jpeg(Vec<u8>),
    Frames(Vec<RasterFrame>),
}

/// What a tool shares with the session that runs it.
pub struct Context {
    pub env: Env,
    /// How many files the caller said it will add; only used for progress.
    pub expected: usize,
    /// Every file has been added.
    pub complete: bool,
    /// Everything that outlives a file: see `kept.rs`.
    kept: Kept,
}

impl Context {
    /// Something the visitor should know about the result. Said once, however often it is noted.
    pub fn note(&mut self, text: impl AsRef<str>) {
        let text = text.as_ref();
        if !self.kept.texts(Kind::Note).any(|known| known == text) {
            self.kept.put_text(Kind::Note, text);
        }
    }

    /// Remember what was learned while a file was opened.
    pub fn opened(&mut self, name: &str, opened: &OpenedPdf) {
        if opened.repaired && !self.kept.texts(Kind::Repaired).any(|known| known == name) {
            self.kept.put_text(Kind::Repaired, name);
        }
    }

    /// A text a tool wants back when the job ends (`remembered`), such as the name of a file it
    /// had nothing to do for. A tool must not keep such texts itself while files come and go.
    pub fn remember(&mut self, text: &str) {
        self.kept.put_text(Kind::Remembered, text);
    }

    pub fn remembered(&self) -> Vec<String> {
        self.kept.texts(Kind::Remembered).map(str::to_string).collect()
    }

    /// The protection for a result made from this file, if the file was protected. The visitor is told.
    pub fn keep(&mut self, opened: &OpenedPdf) -> Option<Seal> {
        self.keep_lock(opened.lock.as_ref())
    }

    /// The same, for a file that has been let go: what was learned about its protection is enough.
    pub fn keep_lock(&mut self, lock: Option<&Lock>) -> Option<Seal> {
        let (seal, note) = keep_protection(lock?, &mut self.env);
        self.note(note);
        Some(seal)
    }

    pub fn progress(&mut self, fraction: f64, message: &str) {
        self.env.report(fraction, message);
    }
}

/// What a tool does. The session takes care of names, protection, writing and notes.
pub trait Tool {
    /// Take one file of the visitor.
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()>;

    /// Take one picture, for a tool that turns pictures into pages.
    fn picture(&mut self, _cx: &mut Context, name: &str, _picture: Picture) -> Outcome<()> {
        Err(EngineError::internal(format!("this tool does not take pictures ({name})")))
    }

    /// Take a file that is not worked on but used: the picture of a watermark.
    fn asset(&mut self, _cx: &mut Context, key: &str, _name: &str, _picture: Picture) -> Outcome<()> {
        Err(EngineError::internal(format!("this tool has no use for “{key}”")))
    }

    /// A font file this tool needs for characters the built-in fonts lack, and those characters.
    /// Asked again after every answer, until nothing more is wanted.
    fn font_wanted(&self) -> Option<(&'static str, String)> {
        None
    }

    /// The answer to `font_wanted`: the font, cut down to the characters it has of those that
    /// were asked for - or nothing, when the font file could not be had.
    fn font(&mut self, _font: Option<ExtraFont>) {}

    /// The next result that is due, if there is one. Called until it answers with nothing, after
    /// every file and once more when all files have been added.
    fn next(&mut self, cx: &mut Context) -> Outcome<Option<Draft>>;

    /// The next result that is not a PDF, if one is due. Asked whenever `next` has nothing, in
    /// the same way: until it answers with nothing.
    fn next_file(&mut self, _cx: &mut Context) -> Outcome<Option<Made>> {
        Ok(None)
    }

    /// The last word: checks that can only be made when everything is done, and the statistics.
    fn end(&mut self, cx: &mut Context) -> Outcome<Vec<(String, Value)>>;
}

struct Current {
    name: String,
    extra: Vec<(String, Value)>,
    body: Body,
}

/// What a result that is ready consists of.
enum Body {
    Pdf { document: Document, pages: usize, sealed: Option<Sealed> },
    File { mime: &'static str, bytes: Vec<u8> },
}

/// Makes the tool a job asked for. A module that has more tools than this crate gives its own.
pub type Factory = fn(&str, &Options, &mut Context) -> Outcome<Box<dyn Tool>>;

/// A file is handed to its receiver in pieces of this size at most.
const FILE_PIECE: usize = 1024 * 1024;

pub struct Session {
    tool: Box<dyn Tool>,
    cx: Context,
    /// How many results have been written; what is known about them is in `cx.kept`.
    written: usize,
    current: Option<Current>,
    bulk_threshold: Option<usize>,
}

/// The name of a result that was written, as it stands in its record.
fn output_name(mut record: &[u8]) -> &str {
    kept::take_text(&mut record)
}

impl Session {
    /// Start a job. `expected` is the number of files that will be added.
    pub fn new(tool: &str, options: &Options, expected: usize, env: Env) -> Outcome<Self> {
        Self::with_tools(tool, options, expected, env, crate::tools::create)
    }

    /// The same, for a module that has more tools than this crate: `create` makes the tool.
    pub fn with_tools(tool: &str, options: &Options, expected: usize, env: Env, create: Factory) -> Outcome<Self> {
        let mut cx = Context { env, expected, complete: false, kept: Kept::new(expected) };
        let tool = create(tool, options, &mut cx)?;
        Ok(Self { tool, cx, written: 0, current: None, bulk_threshold: None })
    }

    /// What the tool of this job shares with it: for a caller that opens a file the way a tool does.
    pub fn context(&mut self) -> &mut Context {
        &mut self.cx
    }

    /// Streams of at least this many bytes of a protected result are offered to the caller for
    /// encryption. Without a threshold the engine encrypts everything itself.
    pub fn set_bulk_threshold(&mut self, threshold: Option<usize>) {
        self.bulk_threshold = threshold;
    }

    pub fn add(&mut self, mut input: InputFile) -> Outcome<()> {
        input.prepare();
        self.tool.add(&mut self.cx, input)
    }

    pub fn picture(&mut self, name: &str, picture: Picture) -> Outcome<()> {
        self.tool.picture(&mut self.cx, name, picture)
    }

    pub fn asset(&mut self, key: &str, name: &str, picture: Picture) -> Outcome<()> {
        self.tool.asset(&mut self.cx, key, name, picture)
    }

    /// The name of a font file the job needs, and the characters it is needed for. To be asked
    /// before the first file is added, and again after every answer (`font`), until it is nothing.
    pub fn font_wanted(&self) -> Option<(&'static str, String)> {
        self.tool.font_wanted()
    }

    /// The font that was asked for, as the fonts module prepared it; nothing when it could not be had.
    pub fn font(&mut self, prepared: Option<&[u8]>) -> Outcome<()> {
        let font = prepared.map(ExtraFont::decode).transpose()?;
        self.tool.font(font);
        Ok(())
    }

    /// Every file has been added.
    pub fn complete(&mut self) {
        self.cx.complete = true;
    }

    /// Prepare the next result. True when there is one; it then has to be written with `write`.
    pub fn next(&mut self) -> Outcome<bool> {
        if self.current.is_some() {
            return Err(EngineError::internal("the previous result has not been written"));
        }
        if let Some(mut draft) = self.tool.next(&mut self.cx)? {
            tidy(&mut draft.document);
            let sealed = match &draft.seal {
                Some(protection) => Some(seal(&mut draft.document, protection, &mut self.cx.env, self.bulk_threshold)?),
                None => None,
            };
            let name = self.free_name(&draft.name);
            self.current = Some(Current { name, extra: draft.extra, body: Body::Pdf { document: draft.document, pages: draft.pages, sealed } });
            return Ok(true);
        }
        let Some(made) = self.tool.next_file(&mut self.cx)? else { return Ok(false) };
        let name = self.free_name(&made.name);
        self.current = Some(Current { name, extra: made.extra, body: Body::File { mime: made.mime, bytes: made.bytes } });
        Ok(true)
    }

    /// The name a result gets: the one it asks for, unless an earlier result of this job has it.
    fn free_name(&self, wanted: &str) -> String {
        unique_name(wanted, |candidate| self.cx.kept.each(Kind::Output).any(|record| output_name(record).eq_ignore_ascii_case(candidate)))
    }

    fn sealed(&self) -> Option<(&Sealed, &Document)> {
        match self.current.as_ref().map(|current| &current.body) {
            Some(Body::Pdf { document, sealed: Some(sealed), .. }) => Some((sealed, document)),
            _ => None,
        }
    }

    /// True when the result that is ready will be written protected.
    pub fn protected(&self) -> bool {
        self.sealed().is_some()
    }

    /// How many streams of the current result the caller may encrypt.
    pub fn bulk_count(&self) -> usize {
        self.sealed().map_or(0, |(sealed, _)| sealed.bulk.len())
    }

    pub fn bulk_key(&self, index: usize) -> &[u8] {
        self.sealed().and_then(|(sealed, _)| sealed.bulk.get(index)).map_or(&[], |item| &item.key)
    }

    pub fn bulk_iv(&self, index: usize) -> [u8; BLOCK_SIZE] {
        self.sealed().and_then(|(sealed, _)| sealed.bulk.get(index)).map_or([0; BLOCK_SIZE], |item| item.iv)
    }

    pub fn bulk_plaintext(&self, index: usize) -> &[u8] {
        self.sealed().map_or(&[], |(sealed, document)| sealed.bulk_plaintext(document, index))
    }

    /// The caller has encrypted stream `index` (AES-CBC with PKCS#7 padding under its key and
    /// vector) and keeps the `length` bytes of ciphertext until the file is written.
    pub fn bulk_taken(&mut self, index: usize, length: usize) -> Outcome<()> {
        match self.current.as_mut().map(|current| &mut current.body) {
            Some(Body::Pdf { document, sealed: Some(sealed), .. }) => sealed.bulk_taken(document, index, length),
            Some(_) => Err(EngineError::internal("the result is not protected")),
            None => Err(EngineError::internal("no result is being written")),
        }
    }

    /// Hand the current result to its receiver.
    pub fn write(&mut self, sink: &mut dyn Sink) -> Outcome<()> {
        let Current { name, extra, body } = self.current.take().ok_or_else(|| EngineError::internal("no result is ready to be written"))?;
        // (size, kind of file, pages + 1 - or 0 for a file that has no pages)
        let (size, mime, pages) = match body {
            Body::Pdf { mut document, pages, sealed } => {
                let size = match &sealed {
                    Some(sealed) => sealed.write(&mut document, sink)?,
                    None => save_pdf(&mut document, sink)?,
                };
                (size, PDF_MIME, pages as u64 + 1)
            }
            Body::File { mime, bytes } => {
                for piece in bytes.chunks(FILE_PIECE) {
                    sink.write(piece)?;
                }
                (bytes.len(), mime, 0)
            }
        };
        // What is known about the result goes into the list that has room for it. Nothing new
        // is made here that would stay behind when the file is gone.
        self.cx.kept.put(Kind::Output, |record| {
            kept::put_text(record, &name);
            kept::put_number(record, size as u64);
            kept::put_text(record, mime);
            kept::put_number(record, pages);
            kept::put_entries(record, &extra);
        });
        drop(name);
        drop(extra);
        self.written += 1;
        // Nothing of this file is held any more: the moment to get room for the next one.
        self.cx.kept.make_room();
        Ok(())
    }

    /// How many results have been written.
    pub fn written(&self) -> usize {
        self.written
    }

    pub fn finish(mut self) -> Outcome<JobResult> {
        if !self.cx.complete || self.current.is_some() {
            return Err(EngineError::internal("the job is not complete"));
        }
        if self.tool.next(&mut self.cx)?.is_some() || self.tool.next_file(&mut self.cx)?.is_some() {
            return Err(EngineError::internal("a result has not been written"));
        }
        let stats = self.tool.end(&mut self.cx)?;
        let mut notes: Vec<String> = self.cx.kept.texts(Kind::Note).map(str::to_string).collect();
        let repaired: Vec<String> = self.cx.kept.texts(Kind::Repaired).map(str::to_string).collect();
        notes.extend(repaired_note(&repaired));
        let outputs = self
            .cx
            .kept
            .each(Kind::Output)
            .map(|mut record| {
                let name = kept::take_text(&mut record).to_string();
                let size = kept::take_number(&mut record) as usize;
                let mime = kept::take_text(&mut record).to_string();
                let mut extra = Vec::new();
                match kept::take_number(&mut record) {
                    0 => {}
                    pages => extra.push(("pages".to_string(), Value::from(pages as usize - 1))),
                }
                extra.extend(kept::take_entries(&mut record));
                OutputInfo { name, mime, size, extra }
            })
            .collect();
        self.cx.env.report(1.0, "Done");
        Ok(JobResult { outputs, stats, notes })
    }
}

/// A receiver that only counts.
struct Counted(usize);

impl Sink for Counted {
    fn write(&mut self, bytes: &[u8]) -> Outcome<()> {
        self.0 += bytes.len();
        Ok(())
    }

    fn external(&mut self, _index: usize, length: usize) -> Outcome<()> {
        self.0 += length;
        Ok(())
    }
}

/// How large the file of this result would be, written exactly as the session writes it. The
/// document is used up by it.
pub fn measure(mut document: Document, protection: Option<&Seal>, env: &mut Env) -> Outcome<usize> {
    tidy(&mut document);
    let mut counted = Counted(0);
    match protection {
        Some(protection) => seal(&mut document, protection, env, None)?.write(&mut document, &mut counted),
        None => save_pdf(&mut document, &mut counted),
    }
}

/// Run a whole job at once: every file is in memory already, and every result is collected in
/// memory. For the command-line runner and for tests; a browser worker drives a session itself.
pub fn run_all(
    tool: &str, options: &Options, inputs: Vec<InputFile>, env: Env, mut feed: impl FnMut(&mut Session, InputFile) -> Outcome<()>,
) -> Outcome<(JobResult, Vec<Vec<u8>>)> {
    let mut session = Session::new(tool, options, inputs.len(), env)?;
    let mut files = Vec::new();
    let drain = |session: &mut Session, files: &mut Vec<Vec<u8>>| -> Outcome<()> {
        while session.next()? {
            let mut file = Vec::new();
            session.write(&mut file)?;
            files.push(file);
        }
        Ok(())
    };
    for input in inputs {
        feed(&mut session, input)?;
        drain(&mut session, &mut files)?;
    }
    session.complete();
    drain(&mut session, &mut files)?;
    Ok((session.finish()?, files))
}
