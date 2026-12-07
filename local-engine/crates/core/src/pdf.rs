//! Opening and writing PDF files, with the answers a visitor needs when something is wrong.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::hash::{Hash, Hasher};

use lopdf::{Dictionary, Document, LoadOptions, Object, ObjectId, SaveOptions, StringFormat};

use crate::error::{EngineError, Outcome};
use crate::host::Env;
use crate::value::Value;
use crate::InputFile;

/// How a file was protected, and which of its passwords the visitor gave.
#[derive(Debug, Clone)]
pub struct Lock {
    /// The /P entry of the file: what a reader may do with it.
    pub permission_bits: i32,
    /// The revision of the security handler the file used.
    pub revision: i64,
    /// The file opens without any password; it only restricts what may be done with it.
    pub opens_freely: bool,
    /// The password that was given opens the file.
    pub user_matched: bool,
    /// The password that was given is the one that may change the restrictions.
    pub owner_matched: bool,
    /// The password that was given; empty when there was none.
    pub password: String,
}

/// A PDF that was read, with what was learned on the way.
pub struct OpenedPdf {
    pub document: Document,
    /// Pages in reading order.
    pub pages: Vec<ObjectId>,
    /// The file was protected; its content is readable now.
    pub was_protected: bool,
    /// How it was protected.
    pub lock: Option<Lock>,
    /// The file's structure was damaged and has been rebuilt while reading.
    pub repaired: bool,
}

/// Why a file could not be read at all.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Unreadable {
    PasswordRequired,
    WrongPassword,
    UnsupportedProtection,
    Damaged,
}

/// Read a file, with its password if it has one. With `rebuild` the table of objects is not
/// trusted: the file is scanned for its objects instead.
///
/// A protected file that is opened without its password comes back from the library as an empty
/// document, not as an error, so the check is made here before anything works on the file.
pub fn load(bytes: &[u8], password: Option<&str>, rebuild: bool) -> Result<Document, Unreadable> {
    // A file that describes its protection inside its trailer cannot be read by the library as
    // it is. Every file that comes in is brought into the other form where it is taken over
    // (`InputFile::prepare`), without a copy; should one arrive here unprepared, a copy is made.
    let prepared;
    let bytes = if crate::trailer::keeps_protection_in_trailer(bytes) {
        let mut copy = bytes.to_vec();
        crate::trailer::give_protection_an_object(&mut copy);
        prepared = copy;
        &prepared[..]
    } else {
        bytes
    };
    let password = password.filter(|password| !password.is_empty());
    let locked = if password.is_some() { Unreadable::WrongPassword } else { Unreadable::PasswordRequired };
    let options = LoadOptions { password: password.map(str::to_string), force_reconstruct: rebuild, ..LoadOptions::default() };
    let document = match Document::load_mem_with_options(bytes, options) {
        Ok(document) => document,
        Err(lopdf::Error::InvalidPassword) | Err(lopdf::Error::Decryption(lopdf::encryption::DecryptionError::IncorrectPassword)) => return Err(locked),
        // A password with characters no password may have: the file cannot have been protected with it.
        Err(lopdf::Error::Decryption(lopdf::encryption::DecryptionError::StringPrep(_))) => return Err(locked),
        Err(lopdf::Error::UnsupportedSecurityHandler(_))
        | Err(lopdf::Error::Decryption(
            lopdf::encryption::DecryptionError::UnsupportedEncryption
            | lopdf::encryption::DecryptionError::UnsupportedVersion
            | lopdf::encryption::DecryptionError::UnsupportedRevision,
        )) => return Err(Unreadable::UnsupportedProtection),
        Err(_) => return Err(Unreadable::Damaged),
    };
    if document.is_encrypted() {
        return Err(locked);
    }
    Ok(document)
}

/// The pages of a document that are really there, in reading order, and how many the document
/// lists that are not.
///
/// The library keeps the place of a page it cannot read, so that the pages after it keep their
/// numbers. Nothing can be done with such a page.
pub fn readable_pages(document: &Document) -> (Vec<ObjectId>, usize) {
    let listed: Vec<ObjectId> = document.get_pages().into_values().collect();
    let mut seen = BTreeSet::new();
    let readable: Vec<ObjectId> = listed.iter().copied().filter(|&page| document.get_dictionary(page).is_ok() && seen.insert(page)).collect();
    let missing = listed.len() - readable.len();
    (readable, missing)
}

/// Replace every reference to an object that does not exist by "nothing", which is what it means.
/// Returns how many there were.
///
/// It matters when objects get new numbers: a reference to a missing object would keep its old
/// number and then point at whatever was given that number.
///
/// One list is shortened instead: the content of a page that is written as several streams. Its
/// entries have no places of their own - a missing one is a piece of the page that is gone -, and
/// a reader that expects streams there finds fault with a "nothing" among them (qpdf: "ignoring
/// non-stream in an array of streams").
pub fn clear_dangling(document: &mut Document) -> usize {
    fn visit(object: &Object, document: &Document, dangling: &mut BTreeSet<ObjectId>) {
        match object {
            Object::Reference(id) => {
                if !document.objects.contains_key(id) {
                    dangling.insert(*id);
                }
            }
            Object::Array(items) => items.iter().for_each(|item| visit(item, document, dangling)),
            Object::Dictionary(dictionary) => dictionary.iter().for_each(|(_, value)| visit(value, document, dangling)),
            Object::Stream(stream) => stream.dict.iter().for_each(|(_, value)| visit(value, document, dangling)),
            _ => {}
        }
    }
    fn clear(object: &mut Object, dangling: &BTreeSet<ObjectId>, cleared: &mut usize) {
        match object {
            Object::Reference(id) => {
                if dangling.contains(id) {
                    *object = Object::Null;
                    *cleared += 1;
                }
            }
            Object::Array(items) => items.iter_mut().for_each(|item| clear(item, dangling, cleared)),
            Object::Dictionary(dictionary) => dictionary.iter_mut().for_each(|(key, value)| {
                if let (b"Contents", Object::Array(pieces)) = (key.as_slice(), &mut *value) {
                    let before = pieces.len();
                    pieces.retain(|piece| !matches!(piece, Object::Reference(id) if dangling.contains(id)));
                    *cleared += before - pieces.len();
                }
                clear(value, dangling, cleared)
            }),
            Object::Stream(stream) => stream.dict.iter_mut().for_each(|(_, value)| clear(value, dangling, cleared)),
            _ => {}
        }
    }

    let mut dangling = BTreeSet::new();
    for object in document.objects.values() {
        visit(object, document, &mut dangling);
    }
    if dangling.is_empty() {
        return 0;
    }
    let mut cleared = 0;
    for object in document.objects.values_mut() {
        clear(object, &dangling, &mut cleared);
    }
    cleared
}

/// Open a PDF for a tool, with its password if it has one.
pub fn open_pdf(input: &InputFile, index: usize) -> Outcome<OpenedPdf> {
    let supplied = input.password.as_deref().filter(|password| !password.is_empty());
    let mut document = load(&input.bytes, supplied, false).map_err(|problem| match problem {
        Unreadable::PasswordRequired | Unreadable::WrongPassword => password_error(input, index, supplied.is_some()),
        Unreadable::UnsupportedProtection => EngineError::new(
            "CORRUPT_FILE",
            format!("“{}” uses a kind of protection that cannot be opened here.", input.name),
        )
        .with("file", input.name.as_str())
        .with("index", index),
        Unreadable::Damaged => corrupt(input, index),
    })?;

    let (pages, missing) = readable_pages(&document);
    if pages.is_empty() {
        return Err(EngineError::new(
            "CORRUPT_FILE",
            format!("“{}” has no readable pages. Try the Repair PDF tool.", input.name),
        )
        .with("file", input.name.as_str())
        .with("index", index));
    }
    clear_dangling(&mut document);
    if missing > 0 {
        // The pages that are left get a page tree without holes.
        crate::pages::set_pages(&mut document, &pages)?;
    }

    let was_protected = document.was_encrypted();
    let lock = read_lock(&document, supplied);
    let repaired = document.xref_recovery.is_some() || missing > 0;
    Ok(OpenedPdf { document, pages, was_protected, lock, repaired })
}

/// Which passwords fit a file that has been opened, and what it allows.
///
/// The library opens a file with either of its passwords and does not say which one it was, so
/// both are tried here against the entries the file was protected with.
pub fn read_lock(document: &Document, supplied: Option<&str>) -> Option<Lock> {
    let state = document.encryption_state.as_ref()?;
    let mut probe = Document::new();
    let entries = probe.add_object(state.encode().ok()?);
    probe.trailer.set("Encrypt", entries);
    if let Ok(identifier) = document.trailer.get(b"ID") {
        probe.trailer.set("ID", identifier.clone());
    }
    let opens_freely = probe.authenticate_user_password("").is_ok();
    Some(Lock {
        permission_bits: state.permissions().bits() as u32 as i32,
        revision: state.revision(),
        opens_freely,
        user_matched: supplied.map_or(opens_freely, |password| probe.authenticate_user_password(password).is_ok()),
        owner_matched: supplied.is_some_and(|password| probe.authenticate_owner_password(password).is_ok()),
        password: supplied.unwrap_or_default().to_string(),
    })
}

/// What the interface asks about a file before a task starts: can it be opened, with this password,
/// and how many pages does it have. The errors are those of `open_pdf`.
pub fn describe_pdf(input: &InputFile) -> Outcome<Vec<(String, Value)>> {
    let opened = open_pdf(input, 0)?;
    Ok(vec![
        ("pages".to_string(), Value::from(opened.pages.len())),
        ("protected".to_string(), Value::from(opened.was_protected)),
        ("repaired".to_string(), Value::from(opened.repaired)),
        ("version".to_string(), Value::from(opened.document.version.as_str())),
    ])
}

fn password_error(input: &InputFile, index: usize, supplied: bool) -> EngineError {
    if supplied {
        EngineError::new("WRONG_PASSWORD", format!("The password for “{}” is not correct.", input.name))
    } else {
        EngineError::new(
            "PASSWORD_REQUIRED",
            format!("“{}” is password protected. Enter its password to continue.", input.name),
        )
    }
    .with("file", input.name.as_str())
    .with("index", index)
}

fn corrupt(input: &InputFile, index: usize) -> EngineError {
    EngineError::new(
        "CORRUPT_FILE",
        format!(
            "“{}” could not be opened. The file is damaged or is not a real PDF. Try the Repair PDF tool.",
            input.name
        ),
    )
    .with("file", input.name.as_str())
    .with("index", index)
}

/// The note a result carries when an input had to be repaired while it was read.
pub fn repaired_note(names: &[String]) -> Option<String> {
    if names.is_empty() {
        return None;
    }
    let listed: Vec<String> = names.iter().take(5).map(|name| format!("“{name}”")).collect();
    Some(format!(
        "{} had a damaged structure and was repaired automatically while being read. Check that the result is complete.",
        listed.join(", ")
    ))
}

/// A page attribute, looked up along the chain of parent nodes when the page itself lacks it.
pub fn inherited(document: &Document, page: ObjectId, key: &[u8]) -> Option<Object> {
    let mut current = Some(page);
    for _ in 0..64 {
        let dictionary = document.get_dictionary(current?).ok()?;
        if let Ok(value) = dictionary.get(key) {
            return Some(value.clone());
        }
        current = dictionary.get(b"Parent").ok().and_then(|parent| parent.as_reference().ok());
    }
    None
}

/// The attributes a page may take from its parents in the page tree.
pub const INHERITABLE: [&[u8]; 4] = [b"Resources", b"MediaBox", b"CropBox", b"Rotate"];

/// A page's dictionary with every inherited attribute written into it, so that the page keeps its
/// size, rotation and resources when it is moved to another tree.
pub fn self_contained_page(document: &Document, page: ObjectId) -> Outcome<Dictionary> {
    let mut dictionary = document.get_dictionary(page).map_err(EngineError::internal)?.clone();
    for key in INHERITABLE {
        if !dictionary.has(key) {
            if let Some(value) = inherited(document, page, key) {
                dictionary.set(key, value);
            }
        }
    }
    Ok(dictionary)
}

/// The later of two PDF versions, such as "1.7" and "2.0". A document that takes pages from
/// several files has to say the latest version any of them needs.
pub fn later_version(first: &str, second: &str) -> String {
    let parts = |version: &str| -> (u32, u32) {
        let (major, minor) = version.split_once('.').unwrap_or((version, "0"));
        (major.trim().parse().unwrap_or(1), minor.trim().parse().unwrap_or(0))
    };
    if parts(second) > parts(first) {
        second.to_string()
    } else {
        first.to_string()
    }
}

/// A fresh file identifier: two equal 16-byte strings, as for a newly created file.
pub fn new_file_id(env: &mut Env) -> Object {
    let identifier: [u8; 16] = env.random_bytes();
    Object::Array(vec![
        Object::String(identifier.to_vec(), StringFormat::Hexadecimal),
        Object::String(identifier.to_vec(), StringFormat::Hexadecimal),
    ])
}

/// The first part of the file identifier, if the file has one.
pub fn first_file_id(document: &Document) -> Option<Vec<u8>> {
    document
        .trailer
        .get(b"ID")
        .ok()
        .and_then(|value| value.as_array().ok())
        .and_then(|parts| parts.first())
        .and_then(|part| part.as_str().ok())
        .map(<[u8]>::to_vec)
        .filter(|identifier| !identifier.is_empty())
}

/// Where a finished file goes, piece by piece. The engine never holds a file it has written.
pub trait Sink {
    fn write(&mut self, bytes: &[u8]) -> Outcome<()>;
    /// The receiver puts in the encrypted stream number `index`, which it made itself.
    fn external(&mut self, index: usize, length: usize) -> Outcome<()>;
}

impl Sink for Vec<u8> {
    fn write(&mut self, bytes: &[u8]) -> Outcome<()> {
        self.extend_from_slice(bytes);
        Ok(())
    }

    fn external(&mut self, _index: usize, _length: usize) -> Outcome<()> {
        Err(EngineError::internal("nobody holds an encrypted stream for this file"))
    }
}

/// Small pieces are gathered before they go on; a large piece - the content of a stream - goes on as it is.
const GATHER: usize = 64 * 1024;

/// What the library writes, handed to a sink and counted.
pub struct SinkWriter<'a> {
    sink: &'a mut dyn Sink,
    gathered: Vec<u8>,
    pub written: usize,
    pub failure: Option<EngineError>,
}

impl<'a> SinkWriter<'a> {
    pub fn new(sink: &'a mut dyn Sink) -> Self {
        Self { sink, gathered: Vec::with_capacity(GATHER), written: 0, failure: None }
    }

    fn pass(&mut self, result: Outcome<()>) -> std::io::Result<()> {
        result.map_err(|error| {
            self.failure = Some(error);
            std::io::Error::other("the receiver of the file failed")
        })
    }

    pub fn put(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        self.written += bytes.len();
        if bytes.len() >= GATHER / 4 {
            self.send()?;
            let result = self.sink.write(bytes);
            return self.pass(result);
        }
        self.gathered.extend_from_slice(bytes);
        if self.gathered.len() >= GATHER {
            self.send()?;
        }
        Ok(())
    }

    /// Hand on what has been gathered.
    pub fn send(&mut self) -> std::io::Result<()> {
        if self.gathered.is_empty() {
            return Ok(());
        }
        let result = self.sink.write(&self.gathered);
        self.gathered.clear();
        self.pass(result)
    }

    pub fn external(&mut self, index: usize, length: usize) -> std::io::Result<()> {
        self.send()?;
        self.written += length;
        let result = self.sink.external(index, length);
        self.pass(result)
    }

    /// The error to report when writing failed: the receiver's own, if it gave one.
    pub fn failed(&mut self, error: std::io::Error) -> EngineError {
        self.failure.take().unwrap_or_else(|| EngineError::internal(error))
    }
}

impl std::io::Write for SinkWriter<'_> {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.put(bytes)?;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// How hard the objects that are gathered in object streams are compressed, on the usual scale
/// from 0 to 9. The library's builder starts at 0 - no compression at all - and has to be told.
const OBJECT_STREAM_COMPRESSION: u32 = 6;

/// Write a complete file that is not protected: object streams, compressed, and a
/// cross-reference stream. Returns the size of the file.
pub fn save_pdf(document: &mut Document, sink: &mut dyn Sink) -> Outcome<usize> {
    let mut writer = SinkWriter::new(sink);
    let options = SaveOptions::builder().use_object_streams(true).use_xref_streams(true).compression_level(OBJECT_STREAM_COMPRESSION).build();
    if let Err(error) = document.save_with_options(&mut writer, options) {
        return Err(writer.failed(error));
    }
    if let Err(error) = writer.send() {
        return Err(writer.failed(error));
    }
    Ok(writer.written)
}

// --------------------------------------------------------------------------- one object for equal objects

/// A dictionary that is a thing of its own - a page, an annotation, a form field, a bookmark - and
/// not a description that two places can share.
fn has_identity(dictionary: &Dictionary) -> bool {
    const KINDS: [&[u8]; 12] =
        [b"Page", b"Pages", b"Catalog", b"Annot", b"Outlines", b"StructTreeRoot", b"StructElem", b"OCG", b"OCMD", b"Sig", b"XRef", b"ObjStm"];
    const MARKS: [&[u8]; 15] = [
        b"Parent", b"P", b"Kids", b"Prev", b"Next", b"First", b"Last", b"Pg", b"K", b"Popup", b"IRT", b"Rect", b"ByteRange", b"StructParent", b"StructParents",
    ];
    dictionary.get(b"Type").and_then(Object::as_name).is_ok_and(|kind| KINDS.contains(&kind)) || MARKS.iter().any(|mark| dictionary.has(mark))
}

fn shareable(object: &Object) -> bool {
    match object {
        Object::Stream(stream) => !has_identity(&stream.dict),
        Object::Dictionary(dictionary) => !has_identity(dictionary),
        Object::Reference(_) => false,
        _ => true,
    }
}

/// A number that equal objects share. For a stream only its ends are looked at; whether two
/// streams really are equal is decided by comparing them.
fn fingerprint(object: &Object, hasher: &mut DefaultHasher) {
    std::mem::discriminant(object).hash(hasher);
    match object {
        Object::Null => {}
        Object::Boolean(flag) => flag.hash(hasher),
        Object::Integer(number) => number.hash(hasher),
        Object::Real(number) => number.to_bits().hash(hasher),
        Object::Name(name) => name.hash(hasher),
        Object::String(bytes, _) => bytes.hash(hasher),
        Object::Array(items) => {
            items.len().hash(hasher);
            items.iter().for_each(|item| fingerprint(item, hasher));
        }
        Object::Dictionary(dictionary) => dictionary_fingerprint(dictionary).hash(hasher),
        Object::Stream(stream) => {
            dictionary_fingerprint(&stream.dict).hash(hasher);
            let content = &stream.content;
            content.len().hash(hasher);
            content[..content.len().min(64)].hash(hasher);
            content[content.len().saturating_sub(64)..].hash(hasher);
        }
        Object::Reference(id) => id.hash(hasher),
    }
}

/// The same number whatever order the entries are in.
fn dictionary_fingerprint(dictionary: &Dictionary) -> u64 {
    dictionary.iter().fold(dictionary.len() as u64, |sum, (key, value)| {
        let mut hasher = DefaultHasher::new();
        key.hash(&mut hasher);
        fingerprint(value, &mut hasher);
        sum.wrapping_add(hasher.finish())
    })
}

fn redirect(object: &mut Object, replaced: &BTreeMap<ObjectId, ObjectId>) {
    match object {
        Object::Reference(id) => {
            if let Some(kept) = replaced.get(id) {
                *id = *kept;
            }
        }
        Object::Array(items) => items.iter_mut().for_each(|item| redirect(item, replaced)),
        Object::Dictionary(dictionary) => dictionary.iter_mut().for_each(|(_, value)| redirect(value, replaced)),
        Object::Stream(stream) => stream.dict.iter_mut().for_each(|(_, value)| redirect(value, replaced)),
        _ => {}
    }
}

/// Keep one object where a document holds several that are equal: the same font described on
/// every page, the same picture or font program brought along by every file of a merge. Returns
/// how many objects went.
///
/// Things that are themselves - pages, annotations, form fields, bookmarks - are never joined,
/// however alike they look.
pub fn merge_duplicates(document: &mut Document) -> usize {
    let mut merged = 0;
    // Objects that only differed in which copy they pointed at are equal in the next round.
    for _ in 0..8 {
        let mut known: HashMap<u64, Vec<ObjectId>> = HashMap::new();
        let mut replaced: BTreeMap<ObjectId, ObjectId> = BTreeMap::new();
        for (&id, object) in &document.objects {
            if !shareable(object) {
                continue;
            }
            let mut hasher = DefaultHasher::new();
            fingerprint(object, &mut hasher);
            let alike = known.entry(hasher.finish()).or_default();
            match alike.iter().find(|other| document.objects.get(other) == Some(object)) {
                Some(&first) => {
                    replaced.insert(id, first);
                }
                None => alike.push(id),
            }
        }
        if replaced.is_empty() {
            break;
        }
        for id in replaced.keys() {
            document.objects.remove(id);
        }
        for object in document.objects.values_mut() {
            redirect(object, &replaced);
        }
        document.trailer.iter_mut().for_each(|(_, value)| redirect(value, &replaced));
        merged += replaced.len();
    }
    merged
}

/// Before a document is written: drop what nothing refers to, and keep one of what is there twice.
pub fn tidy(document: &mut Document) {
    document.prune_objects();
    merge_duplicates(document);
}

/// Streams shorter than this are left as they are: compressing them saves nothing worth the work.
const SMALLEST_STREAM_TO_COMPRESS: usize = 512;

/// Compress every stream that is stored without any compression.
///
/// Most files compress their streams; some do not - scans written by simple tools, for example -
/// and for them this is the difference between a result of 12 MB and one of 74 kB. The content is
/// not changed: a reader decompresses it again. Today's server engine does the same when it writes
/// a file. Called right after a file has been read, so that the engine holds the small form from
/// then on. Returns how many streams were compressed.
pub fn compress_plain_streams(document: &mut Document) -> usize {
    use std::io::Write;

    let mut compressed_streams = 0;
    for object in document.objects.values_mut() {
        let Object::Stream(stream) = object else { continue };
        if stream.dict.has(b"Filter") || stream.content.len() < SMALLEST_STREAM_TO_COMPRESS {
            continue;
        }
        // A document's metadata is left readable for programs that look for it without reading
        // PDF, as the standard recommends - and as the archival variants of PDF require.
        if stream.dict.get(b"Type").and_then(Object::as_name).is_ok_and(|kind| kind == b"Metadata") {
            continue;
        }
        let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::new(6));
        if encoder.write_all(&stream.content).is_err() {
            continue;
        }
        let Ok(mut compressed) = encoder.finish() else { continue };
        // The buffer grew in steps; what it holds beyond the data would stay with the document.
        compressed.shrink_to_fit();
        // Only if it helps: data that is compressed inside already (a JPEG without its filter name
        // would be damaged anyway) stays as it is.
        if compressed.len() + 32 < stream.content.len() {
            stream.dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
            // Parameters without a filter mean nothing, and would now be read as the new filter's.
            stream.dict.remove(b"DecodeParms");
            stream.set_content(compressed);
            compressed_streams += 1;
        }
    }
    compressed_streams
}

/// A real number as the library stores it.
pub fn real(value: f64) -> Object {
    Object::Real(value as f32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Stream};

    #[test]
    fn the_later_version_wins() {
        assert_eq!(later_version("1.7", "2.0"), "2.0");
        assert_eq!(later_version("1.7", "1.4"), "1.7");
        assert_eq!(later_version("1.4", "1.10"), "1.10");
        assert_eq!(later_version("2.0", "garbage"), "2.0");
    }

    #[test]
    fn a_reference_to_a_missing_object_becomes_nothing_and_leaves_the_content_of_a_page() {
        let mut document = Document::with_version("1.7");
        let kept = document.add_object(Stream::new(dictionary! {}, b"q Q".to_vec()));
        let missing = (900, 0);
        let other = (901, 0);
        // The content of a page in three pieces, of which two are gone; a remark that is gone;
        // and a destination, whose entries have places of their own.
        let page = document.add_object(dictionary! {
            "Type" => "Page",
            "Contents" => vec![Object::Reference(missing), Object::Reference(kept), Object::Reference(other)],
            "Annots" => vec![Object::Reference(missing)],
            "Thumb" => Object::Reference(other),
        });
        let action = document.add_object(dictionary! { "D" => vec![Object::Reference(missing), Object::Name(b"Fit".to_vec())] });
        // A remark says what it says in an entry of the same name: text, which is left alone.
        let remark = document.add_object(dictionary! { "Type" => "Annot", "Contents" => Object::string_literal("as it was") });

        assert_eq!(clear_dangling(&mut document), 5);

        let page = document.get_dictionary(page).unwrap();
        assert_eq!(page.get(b"Contents").unwrap().as_array().unwrap(), &vec![Object::Reference(kept)], "the pieces that are gone leave the list");
        assert_eq!(page.get(b"Annots").unwrap().as_array().unwrap(), &vec![Object::Null]);
        assert_eq!(page.get(b"Thumb").unwrap(), &Object::Null);
        let destination = document.get_dictionary(action).unwrap().get(b"D").unwrap().as_array().unwrap();
        assert_eq!(destination, &vec![Object::Null, Object::Name(b"Fit".to_vec())], "a list whose entries have places keeps them");
        assert_eq!(document.get_dictionary(remark).unwrap().get(b"Contents").unwrap(), &Object::string_literal("as it was"));
        assert_eq!(clear_dangling(&mut document), 0);
    }

    #[test]
    fn the_objects_of_a_written_file_are_compressed() {
        let mut document = Document::with_version("1.7");
        let tree = document.new_object_id();
        let pages: Vec<Object> = (0..40)
            .map(|_| Object::Reference(document.add_object(dictionary! { "Type" => "Page", "Parent" => tree, "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()] })))
            .collect();
        document.objects.insert(tree, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 40, "Kids" => pages }));
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree });
        document.trailer.set("Root", catalog);

        let mut file: Vec<u8> = Vec::new();
        let size = save_pdf(&mut document, &mut file).unwrap();
        assert_eq!(size, file.len());
        // Forty pages that read alike: written out they are some 3 kB, compressed a fraction.
        assert!(file.len() < 1500, "{} bytes", file.len());
        let find = |words: &[u8]| file.windows(words.len()).position(|window| window == words);
        let stream = find(b"/Type/ObjStm").expect("the objects are gathered in a stream");
        let around = &file[stream.saturating_sub(120)..(stream + 120).min(file.len())];
        assert!(around.windows(19).any(|window| window == b"/Filter/FlateDecode"), "and that stream is compressed");
        assert!(find(b"/MediaBox").is_none(), "no page is written in the clear");
        // ... and a reader finds every page again.
        let read = Document::load_mem(&file).unwrap();
        assert_eq!(read.get_pages().len(), 40);
    }

    #[test]
    fn plain_streams_are_compressed_and_others_left_alone() {
        let mut document = Document::with_version("1.7");
        let text = b"0 0 0 rg 72 720 100 12 re f ".repeat(400);
        let plain = document.add_object(Stream::new(dictionary! {}, text.clone()).with_compression(false));
        let short = document.add_object(Stream::new(dictionary! {}, b"q Q".to_vec()).with_compression(false));
        let filtered = document.add_object(Stream::new(dictionary! { "Filter" => "DCTDecode" }, text.clone()).with_compression(false));
        // Bytes that do not compress: the stream stays as it is.
        let mut state = 0x9E37_79B9_7F4A_7C15_u64;
        let noise: Vec<u8> = (0..4096)
            .map(|_| {
                // xorshift: bytes without any pattern a compressor could use.
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                (state >> 32) as u8
            })
            .collect();
        let random = document.add_object(Stream::new(dictionary! {}, noise.clone()).with_compression(false));
        let metadata = document.add_object(Stream::new(dictionary! { "Type" => "Metadata", "Subtype" => "XML" }, text.clone()).with_compression(false));

        assert_eq!(compress_plain_streams(&mut document), 1);

        let stream = document.get_object(plain).unwrap().as_stream().unwrap();
        assert_eq!(stream.dict.get(b"Filter").unwrap().as_name().unwrap(), b"FlateDecode");
        assert!(stream.content.len() < text.len() / 10);
        assert_eq!(stream.content.capacity(), stream.content.len(), "no unused space stays with the document");
        assert_eq!(stream.dict.get(b"Length").unwrap().as_i64().unwrap(), stream.content.len() as i64);
        assert_eq!(stream.decompressed_content().unwrap(), text);

        assert_eq!(document.get_object(short).unwrap().as_stream().unwrap().content, b"q Q");
        let untouched = document.get_object(filtered).unwrap().as_stream().unwrap();
        assert_eq!(untouched.content, text);
        assert_eq!(untouched.dict.get(b"Filter").unwrap().as_name().unwrap(), b"DCTDecode");
        let kept = document.get_object(random).unwrap().as_stream().unwrap();
        assert!(!kept.dict.has(b"Filter"));
        assert_eq!(kept.content, noise);
        let readable = document.get_object(metadata).unwrap().as_stream().unwrap();
        assert!(!readable.dict.has(b"Filter"), "metadata stays readable without a PDF reader");
        assert_eq!(readable.content, text);

        // A second pass finds nothing to do.
        assert_eq!(compress_plain_streams(&mut document), 0);
    }

    #[test]
    fn equal_objects_become_one_and_things_of_their_own_stay_apart() {
        let mut document = Document::with_version("1.7");
        let program = b"font program ".repeat(100);
        let mut fonts = Vec::new();
        for _ in 0..3 {
            let file = document.add_object(Stream::new(dictionary! { "Length1" => 1300 }, program.clone()).with_compression(false));
            let descriptor = document.add_object(dictionary! { "Type" => "FontDescriptor", "FontName" => "Example", "FontFile2" => file });
            fonts.push(document.add_object(dictionary! { "Type" => "Font", "Subtype" => "TrueType", "BaseFont" => "Example", "FontDescriptor" => descriptor }));
        }
        let other = document.add_object(Stream::new(dictionary! { "Length1" => 1300 }, b"FONT program ".repeat(100)).with_compression(false));
        let tree = document.new_object_id();
        let mut pages = Vec::new();
        for &font in &fonts {
            // Three pages that look exactly alike - and are three pages.
            pages.push(document.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => tree,
                "MediaBox" => vec![0.into(), 0.into(), 100.into(), 100.into()],
                "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
            }));
        }
        document.objects.insert(
            tree,
            Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 3, "Kids" => pages.iter().map(|&page| Object::Reference(page)).collect::<Vec<_>>() }),
        );
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree, "Keep" => other });
        document.trailer.set("Root", catalog);

        // Font files first, then the descriptors that now name the same file, then the fonts.
        assert_eq!(merge_duplicates(&mut document), 6);
        assert_eq!(document.get_pages().len(), 3);
        let named: Vec<ObjectId> = pages
            .iter()
            .map(|&page| {
                let resources = document.get_dictionary(page).unwrap().get(b"Resources").unwrap().as_dict().unwrap();
                resources.get(b"Font").unwrap().as_dict().unwrap().get(b"F1").unwrap().as_reference().unwrap()
            })
            .collect();
        assert!(named.iter().all(|&font| font == fonts[0]));
        assert!(document.objects.contains_key(&other), "a stream that differs in one letter is another stream");
        assert_eq!(merge_duplicates(&mut document), 0);
    }
}
