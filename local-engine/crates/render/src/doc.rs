//! A PDF opened for looking at.
//!
//! The core opens every file first: it knows the passwords, the kinds of damage and the answers
//! a visitor gets for them, and a tool of this crate must not answer differently from the tools
//! of the core. The renderer then reads the same file - the bytes as they came, or, for a file
//! that was protected or had to be repaired, the document as the core has it. A file with
//! fields or remarks that bring no picture of themselves is read with the pictures a reader
//! would draw for them.

use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use hayro::hayro_interpret::font::FontQuery;
use hayro::hayro_interpret::{InterpreterSettings, InterpreterWarning};
use hayro::hayro_syntax::page::Page;
use hayro::hayro_syntax::Pdf;
use paperloom_core::lopdf::{Dictionary, Document, Object, ObjectId, Stream};
use paperloom_core::pdf::{open_pdf, save_pdf, Lock, OpenedPdf};
use paperloom_core::session::Context;
use paperloom_core::{EngineError, InputFile, Outcome};

/// A file the renderer can read.
pub struct Seen {
    pub name: String,
    pub pdf: Pdf,
    /// How the file was protected, for a result that is a PDF again.
    pub lock: Option<Lock>,
}

impl Seen {
    pub fn page_count(&self) -> usize {
        self.pdf.pages().len()
    }

    pub fn page(&self, index: usize) -> Outcome<&Page<'_>> {
        self.pdf.pages().get(index).ok_or_else(|| EngineError::internal(format!("there is no page {}", index + 1)))
    }

    /// Let go of what the renderer has kept of the pages it has read.
    ///
    /// It keeps what every page it has read draws, unpacked, for as long as the file is open:
    /// a few kilobytes for a page of text, megabytes for a map or a building plan. A job that
    /// goes through a long file calls this every so often, between two pages, and the file is
    /// read anew from the same bytes - only its table of contents, which is quick.
    pub fn forget(&mut self) {
        let pages = self.page_count();
        if let Ok(fresh) = Pdf::new(self.pdf.data().clone()) {
            if fresh.pages().len() == pages {
                self.pdf = fresh;
            }
        }
    }

    /// The bytes of what page `index` draws, unpacked: what the renderer keeps of it.
    pub fn kept_of(&self, index: usize) -> usize {
        self.pdf.pages().get(index).and_then(Page::page_stream).map_or(0, <[u8]>::len)
    }
}

/// A job lets go of what the renderer keeps (`Seen::forget`) after this many pages ...
pub const PAGES_IN_A_ROUND: usize = 256;
/// ... or when the pages read since then draw this many bytes, unpacked.
pub const BYTES_IN_A_ROUND: usize = 16 * 1024 * 1024;

/// What has been read of a file since the renderer last let go.
#[derive(Default)]
pub struct Round {
    pages: usize,
    bytes: usize,
}

impl Round {
    /// Page `index` has been read.
    pub fn read(&mut self, seen: &Seen, index: usize) {
        self.pages += 1;
        self.bytes += seen.kept_of(index);
    }

    pub fn is_over(&self) -> bool {
        self.pages >= PAGES_IN_A_ROUND || self.bytes >= BYTES_IN_A_ROUND
    }
}

fn undrawable(name: &str, index: usize) -> EngineError {
    EngineError::new("CORRUPT_FILE", format!("“{name}” could not be read page by page. Try the Repair PDF tool first."))
        .with("file", name)
        .with("index", index)
}

/// The renderer's view of a document the core has open: the document written out once more,
/// without protection and with its structure in order.
fn rewritten(opened: &mut OpenedPdf, name: &str, index: usize) -> Outcome<Pdf> {
    let mut bytes = Vec::new();
    save_pdf(&mut opened.document, &mut bytes)?;
    Pdf::new(bytes).map_err(|_| undrawable(name, index))
}

const BROTLI: &[u8] = b"BrotliDecode";

/// No stream is unpacked to more than this, so that a small file made to exhaust memory cannot.
const LARGEST_STREAM: usize = 256 * 1024 * 1024;

/// The streams of a document that are compressed with Brotli. The renderer cannot read them.
fn brotli_streams(document: &Document) -> Vec<ObjectId> {
    document
        .objects
        .iter()
        .filter(|(_, object)| matches!(object, Object::Stream(stream) if stream.filters().is_ok_and(|filters| filters.contains(&BROTLI))))
        .map(|(id, _)| *id)
        .collect()
}

/// Compress one stream the common way instead of with Brotli. Whatever else the stream is
/// encoded with after that - a JPEG picture, say - stays as it is.
fn repack(stream: &mut Stream) -> Result<(), ()> {
    let filters: Vec<Vec<u8>> = stream.filters().map_err(|_| ())?.into_iter().map(<[u8]>::to_vec).collect();
    let Some(position) = filters.iter().rposition(|name| name == BROTLI) else { return Ok(()) };
    // The settings of each step, as the PDF library reads them: a list, or one for all.
    let settings: Vec<Object> = match stream.dict.get(b"DecodeParms") {
        Ok(Object::Array(items)) => (0..filters.len()).map(|index| items.get(index).cloned().unwrap_or(Object::Null)).collect(),
        Ok(Object::Dictionary(one)) => vec![Object::Dictionary(one.clone()); filters.len()],
        _ => vec![Object::Null; filters.len()],
    };

    // Undo every step up to and including the Brotli compression. Its own settings are not
    // applied here: they describe the data inside, and go on describing it.
    let mut head = Dictionary::new();
    head.set("Filter", Object::Array(filters[..=position].iter().map(|name| Object::Name(name.clone())).collect()));
    head.set("DecodeParms", Object::Array(settings[..position].iter().cloned().chain([Object::Null]).collect()));
    let plain = Stream::new(head, stream.content.clone()).decompressed_content_with_limit(LARGEST_STREAM).map_err(|_| ())?;

    let mut packed = Vec::with_capacity(plain.len() / 3 + 64);
    let mut encoder = flate2::write::ZlibEncoder::new(&mut packed, flate2::Compression::default());
    encoder.write_all(&plain).map_err(|_| ())?;
    encoder.finish().map_err(|_| ())?;
    drop(plain);

    let mut names = vec![Object::Name(b"FlateDecode".to_vec())];
    names.extend(filters[position + 1..].iter().map(|name| Object::Name(name.clone())));
    let kept: Vec<Object> = settings[position..].to_vec();
    if kept.iter().all(|setting| matches!(setting, Object::Null)) {
        stream.dict.remove(b"DecodeParms");
    } else {
        stream.dict.set("DecodeParms", if kept.len() == 1 { kept[0].clone() } else { Object::Array(kept) });
    }
    stream.dict.set("Filter", if names.len() == 1 { names.remove(0) } else { Object::Array(names) });
    stream.set_content(packed);
    Ok(())
}

/// Open one file of a job for the renderer alone. The core's document is let go.
pub fn open(cx: &mut Context, input: InputFile, index: usize) -> Outcome<Seen> {
    let (seen, _) = open_both(cx, input, index, false)?;
    Ok(seen)
}

/// Open one file of a job for the renderer and, with `keep`, for the core as well: page `n` of
/// the one is page `n` of the other.
pub fn open_both(cx: &mut Context, input: InputFile, index: usize, keep: bool) -> Outcome<(Seen, Option<OpenedPdf>)> {
    let (seen, opened, _) = open_with_bytes(cx, input, index, keep, false)?;
    Ok((seen, opened))
}

/// The file as it came, for a tool that may have to give it back unchanged: the bytes the
/// renderer reads, or - for a file the renderer reads in another form - the bytes that were kept.
pub struct AsItCame {
    kept: Option<Vec<u8>>,
}

impl AsItCame {
    pub fn bytes<'a>(&'a self, seen: &'a Seen) -> &'a [u8] {
        match &self.kept {
            Some(bytes) => bytes,
            None => seen.pdf.data().as_ref(),
        }
    }
}

/// Open one file of a job for the renderer and for the core, and keep hold of the file as it came.
pub fn open_keeping(cx: &mut Context, input: InputFile, index: usize) -> Outcome<(Seen, OpenedPdf, AsItCame)> {
    let (seen, opened, kept) = open_with_bytes(cx, input, index, true, true)?;
    Ok((seen, opened.ok_or_else(|| EngineError::internal("the document was not kept open"))?, AsItCame { kept }))
}

fn open_with_bytes(cx: &mut Context, input: InputFile, index: usize, keep: bool, keep_bytes: bool) -> Outcome<(Seen, Option<OpenedPdf>, Option<Vec<u8>>)> {
    let mut opened = open_pdf(&input, index)?;
    let InputFile { name, bytes, .. } = input;
    cx.opened(&name, &opened);
    let pages = opened.pages.len();
    let lock = opened.lock.clone();

    // A file that needed neither a password nor a repair is read as it came, which is what a
    // reader of the file would see. Should the renderer count other pages than the core, the
    // two do not agree about the file, and the core's document decides.
    // Streams compressed with Brotli are compressed the common way for the renderer. (Without
    // the decoder module this fails, the engine notes that the module is wanted, and the job
    // is run again once it is there.)
    let brotli = brotli_streams(&opened.document);
    for id in &brotli {
        if let Ok(Object::Stream(stream)) = opened.document.get_object_mut(*id) {
            repack(stream).map_err(|()| undrawable(&name, index))?;
        }
    }
    // A field or a remark that brings no picture of itself is drawn by a reader as the reader
    // sees fit. The renderer draws the pictures a file brings, so such a file is read with the
    // pictures this engine draws for them - lent to the document while it is written out for
    // the renderer, and taken back: what a tool writes afterwards is the file as it came.
    let lent = paperloom_edit::looks::lend(&mut opened.document, &opened.pages);
    let mut kept: Option<Vec<u8>> = None;
    let direct = if opened.was_protected || opened.repaired || !brotli.is_empty() || lent.is_some() {
        // The bytes are of no use to the renderer; unless someone wants them kept, they go
        // before the document is written out.
        if keep_bytes {
            kept = Some(bytes);
        } else {
            drop(bytes);
        }
        None
    } else if keep_bytes {
        // Should the renderer refuse the file, it must not take the bytes with it: both hold
        // on to the same bytes, and they are not copied.
        let shared = Arc::new(bytes);
        match Pdf::new(shared.clone()).ok().filter(|pdf| pdf.pages().len() == pages) {
            Some(pdf) => Some(pdf),
            None => {
                kept = Some(Arc::try_unwrap(shared).unwrap_or_else(|shared| shared.as_ref().clone()));
                None
            }
        }
    } else {
        Pdf::new(bytes).ok().filter(|pdf| pdf.pages().len() == pages)
    };
    let pdf = match direct {
        Some(pdf) => Ok(pdf),
        None => rewritten(&mut opened, &name, index),
    };
    if let Some(lent) = lent {
        lent.take_back(&mut opened.document);
    }
    let pdf = pdf?;
    if pdf.pages().len() != pages {
        return Err(undrawable(&name, index));
    }
    Ok((Seen { name, pdf, lock }, keep.then_some(opened), kept))
}

/// What the renderer could not do while it read a file. It does not stop for any of it: it
/// leaves out what it cannot draw. The visitor is told instead (`Watch::tell`).
#[derive(Default)]
struct Missed {
    fonts: AtomicUsize,
    pictures: AtomicUsize,
    /// Text of Chinese, Japanese or Korean in a font that is not in the file: reading it needs
    /// character tables and a font that this engine does not bring yet.
    east_asian: AtomicBool,
}

/// The settings for reading one file, and what was missed while reading it.
pub struct Watch {
    pub settings: InterpreterSettings,
    missed: Arc<Missed>,
}

impl Watch {
    pub fn new() -> Self {
        let missed = Arc::new(Missed::default());
        // The stand-ins for the 14 fonts every reader has to bring are built in.
        let mut settings = InterpreterSettings::default();
        let noted = missed.clone();
        settings.warning_sink = Arc::new(move |warning| match warning {
            InterpreterWarning::UnsupportedFont => {
                noted.fonts.fetch_add(1, Ordering::Relaxed);
            }
            InterpreterWarning::ImageDecodeFailure => {
                noted.pictures.fetch_add(1, Ordering::Relaxed);
            }
            _ => {}
        });
        let noted = missed.clone();
        settings.cmap_resolver = Arc::new(move |_| {
            noted.east_asian.store(true, Ordering::Relaxed);
            None
        });
        let noted = missed.clone();
        let stand_in = settings.font_resolver.clone();
        settings.font_resolver = Arc::new(move |query| {
            if let FontQuery::Fallback(wanted) = query {
                if wanted.character_collection.is_some() {
                    noted.east_asian.store(true, Ordering::Relaxed);
                }
            }
            stand_in(query)
        });
        Self { settings, missed }
    }

    /// True when something of the file could not be read so far.
    pub fn missed_something(&self) -> bool {
        self.missed.east_asian.load(Ordering::Relaxed) || self.missed.fonts.load(Ordering::Relaxed) > 0 || self.missed.pictures.load(Ordering::Relaxed) > 0
    }

    /// Tell the visitor what of a file could not be read. `result` says what it is missing
    /// from: "the pictures", "the text".
    pub fn tell(&self, cx: &mut Context, name: &str, result: &str) {
        if self.missed.east_asian.swap(false, Ordering::Relaxed) {
            cx.note(format!(
                "“{name}” has Chinese, Japanese or Korean text in a font that is not part of the file. This application cannot read such text yet: it is missing from {result}."
            ));
            // The renderer reports the same fonts as unreadable; once is enough.
            self.missed.fonts.store(0, Ordering::Relaxed);
        }
        if self.missed.fonts.swap(0, Ordering::Relaxed) > 0 {
            cx.note(format!("“{name}” uses a font that could not be read. Text in that font is missing from {result}."));
        }
        match self.missed.pictures.swap(0, Ordering::Relaxed) {
            0 => {}
            1 => cx.note(format!("A picture in “{name}” could not be read. It is missing from {result}.")),
            count => cx.note(format!("{count} pictures in “{name}” could not be read. They are missing from {result}.")),
        }
    }
}

impl Default for Watch {
    fn default() -> Self {
        Self::new()
    }
}
