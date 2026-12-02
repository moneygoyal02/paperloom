//! Opening and writing PDF files, with the answers a visitor needs when something is wrong.

use lopdf::{Dictionary, Document, LoadOptions, Object, ObjectId, SaveOptions, StringFormat};

use crate::error::{EngineError, Outcome};
use crate::host::Env;
use crate::value::Value;
use crate::InputFile;

/// A PDF that was read, with what was learned on the way.
pub struct OpenedPdf {
    pub document: Document,
    /// Pages in reading order.
    pub pages: Vec<ObjectId>,
    /// The file was protected; its content is readable now.
    pub was_protected: bool,
    /// The file's structure was damaged and has been rebuilt while reading.
    pub repaired: bool,
}

/// Open a PDF, with its password if it has one.
///
/// A protected file that is opened without its password comes back from the library as an empty
/// document, not as an error, so the check is made here before anything works on the file.
pub fn open_pdf(input: &InputFile, index: usize) -> Outcome<OpenedPdf> {
    let supplied = input.password.as_deref().filter(|password| !password.is_empty());
    let options = LoadOptions { password: supplied.map(str::to_string), ..LoadOptions::default() };

    let document = match Document::load_mem_with_options(&input.bytes, options) {
        Ok(document) => document,
        Err(lopdf::Error::InvalidPassword) | Err(lopdf::Error::Decryption(lopdf::encryption::DecryptionError::IncorrectPassword)) => {
            return Err(password_error(input, index, supplied.is_some()));
        }
        Err(lopdf::Error::UnsupportedSecurityHandler(_))
        | Err(lopdf::Error::Decryption(
            lopdf::encryption::DecryptionError::UnsupportedEncryption
            | lopdf::encryption::DecryptionError::UnsupportedVersion
            | lopdf::encryption::DecryptionError::UnsupportedRevision,
        )) => {
            return Err(EngineError::new(
                "CORRUPT_FILE",
                format!("“{}” uses a kind of protection that cannot be opened here.", input.name),
            )
            .with("file", input.name.as_str())
            .with("index", index));
        }
        Err(_) => return Err(corrupt(input, index)),
    };

    if document.is_encrypted() {
        return Err(password_error(input, index, supplied.is_some()));
    }

    let pages: Vec<ObjectId> = document.get_pages().into_values().collect();
    if pages.is_empty() {
        return Err(EngineError::new(
            "CORRUPT_FILE",
            format!("“{}” has no readable pages. Try the Repair PDF tool.", input.name),
        )
        .with("file", input.name.as_str())
        .with("index", index));
    }

    let was_protected = document.was_encrypted();
    let repaired = document.xref_recovery.is_some();
    Ok(OpenedPdf { document, pages, was_protected, repaired })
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

/// Write a complete file: object streams and a cross-reference stream for a plain document. For a
/// protected one the library writes every object separately, as an object stream would have to be
/// encrypted as a whole.
pub fn save_pdf(document: &mut Document) -> Outcome<Vec<u8>> {
    // The space is taken once. A buffer that grows by doubling holds its old and its new copy at
    // the same time, which for a large file is the difference between two and three times its size.
    let mut output = Vec::with_capacity(written_size_estimate(document));
    let options = SaveOptions::builder().use_object_streams(true).use_xref_streams(true).build();
    document.save_with_options(&mut output, options).map_err(EngineError::internal)?;
    Ok(output)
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

/// Roughly how large the written file will be: the streams as they are, and a little for every
/// other object. Too small only costs a second allocation; it is never relied on.
fn written_size_estimate(document: &Document) -> usize {
    document
        .objects
        .values()
        .map(|object| match object {
            Object::Stream(stream) => stream.content.len() + 256,
            _ => 96,
        })
        .sum::<usize>()
        + 4096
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
}
