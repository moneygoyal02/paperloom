//! Writing a protected file: what a reader may do with it, and the file itself.
//!
//! A protected file is written by this module, not by the library. Every stream is encrypted while
//! it is written, straight into the receiver of the file, so that the engine never holds a second,
//! encrypted copy of anything. Large streams can be left to the caller - the browser's own AES is
//! many times faster than AES inside WebAssembly - and then the engine lets go of their content as
//! soon as the caller has encrypted it, and only says where each one belongs in the file.
//!
//! The vector of every stream is drawn before any of that happens. Whoever encrypts a stream, the
//! file is the same, byte for byte.

use std::collections::BTreeMap;
use std::io::Write;

use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, StringFormat};

use crate::crypt::{self, Algorithm, SecurityHandler, BLOCK_SIZE};
use crate::error::{EngineError, Outcome};
use crate::host::Env;
use crate::options::{opt_bool, opt_str, Options};
use crate::pdf::{first_file_id, Lock, Sink, SinkWriter};
use crate::value::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Printing {
    High,
    Low,
    None,
}

/// What a reader may do with a protected file once it is open.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Permissions {
    pub printing: Printing,
    pub copying: bool,
    pub modifying: bool,
    pub annotating: bool,
    pub form_filling: bool,
    pub assembly: bool,
    pub accessibility: bool,
}

impl Permissions {
    pub fn everything() -> Self {
        Self { printing: Printing::High, copying: true, modifying: true, annotating: true, form_filling: true, assembly: true, accessibility: true }
    }

    /// Read the permissions of a job; whatever is not mentioned is `default`.
    pub fn from_options(options: &Options, default: bool) -> Outcome<Self> {
        let printing = match opt_str(options, "allowPrinting", if default { "high" } else { "none" }, Some(&["high", "low", "none"]), 20)?.as_str() {
            "high" => Printing::High,
            "low" => Printing::Low,
            _ => Printing::None,
        };
        Ok(Self {
            printing,
            copying: opt_bool(options, "allowCopying", default),
            modifying: opt_bool(options, "allowModifying", default),
            annotating: opt_bool(options, "allowAnnotating", default),
            form_filling: opt_bool(options, "allowFormFilling", default),
            assembly: opt_bool(options, "allowAssembly", default),
            accessibility: opt_bool(options, "allowAccessibility", true),
        })
    }

    /// The permissions a file was protected with, from its /P entry.
    pub fn from_bits(bits: i32, revision: i64) -> Self {
        let allows = |bit: u32| bits as u32 & (1 << (bit - 1)) != 0;
        let printing = match (allows(3), revision < 3 || allows(12)) {
            (false, _) => Printing::None,
            (true, true) => Printing::High,
            (true, false) => Printing::Low,
        };
        // The second revision knew four permissions; the later ones are then as open as the first allow.
        let later = |bit: u32, fallback: u32| if revision < 3 { allows(fallback) } else { allows(bit) };
        Self {
            printing,
            copying: allows(5),
            modifying: allows(4),
            annotating: allows(6),
            form_filling: later(9, 6),
            assembly: later(11, 4),
            accessibility: true,
        }
    }

    /// True when nothing is forbidden.
    pub fn is_everything(&self) -> bool {
        *self == Self::everything()
    }

    /// The value of the /P entry: a bit for each permission, numbered from 1, and every bit that
    /// has no meaning set. Copying for accessibility (bit 10) is always allowed with the two
    /// revisions written here; readers no longer let a file forbid it.
    pub fn bits(&self) -> i32 {
        let mut bits: u32 = 0xFFFF_FFFC;
        let mut forbid = |bit: u32| bits &= !(1 << (bit - 1));
        match self.printing {
            Printing::High => {}
            Printing::Low => forbid(12),
            Printing::None => {
                forbid(3);
                forbid(12);
            }
        }
        if !self.modifying {
            forbid(4);
        }
        if !self.copying {
            forbid(5);
        }
        if !self.annotating {
            forbid(6);
        }
        if !self.form_filling {
            forbid(9);
        }
        if !self.assembly {
            forbid(11);
        }
        bits as i32
    }

    pub fn describe(&self) -> Value {
        let printing = match self.printing {
            Printing::High => "high",
            Printing::Low => "low",
            Printing::None => "none",
        };
        Value::Map(vec![
            ("printing".to_string(), Value::from(printing)),
            ("copying".to_string(), Value::from(self.copying)),
            ("modifying".to_string(), Value::from(self.modifying)),
            ("annotating".to_string(), Value::from(self.annotating)),
            ("formFilling".to_string(), Value::from(self.form_filling)),
            ("assembly".to_string(), Value::from(self.assembly)),
            ("accessibility".to_string(), Value::from(self.accessibility)),
        ])
    }
}

/// How a file is to be protected when it is written.
#[derive(Debug, Clone)]
pub struct Seal {
    pub user_password: String,
    pub owner_password: String,
    pub permissions: Permissions,
    pub algorithm: Algorithm,
}

/// A password nobody knows: for a result that has to stay restricted although the password that
/// could lift the restrictions was not given. It cannot be read back out of a file either.
fn unknown_password(env: &mut Env) -> String {
    env.random_bytes::<18>().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The protection for a file that was made from a protected one, and the note that tells the visitor.
///
/// - A file that only restricted what may be done with it stays restricted, and opens freely.
/// - A file that was opened with its password keeps that password and its restrictions.
///
/// The result is always written with AES-256.
pub fn keep_protection(lock: &Lock, env: &mut Env) -> (Seal, &'static str) {
    let permissions = Permissions::from_bits(lock.permission_bits, lock.revision);
    let supplied = lock.password.clone();
    let owner_known = !supplied.is_empty() && lock.owner_matched;
    let (user_password, owner_password) = if lock.opens_freely {
        (String::new(), if owner_known { supplied } else { unknown_password(env) })
    } else if owner_known || permissions.is_everything() {
        (supplied.clone(), supplied)
    } else {
        (supplied, unknown_password(env))
    };
    let note = if user_password.is_empty() {
        "The result keeps the restrictions (permissions) of the original file."
    } else {
        "The result is protected with the same password as the original file."
    };
    (Seal { user_password, owner_password, permissions, algorithm: Algorithm::Aes256 }, note)
}

/// A stream that the caller may encrypt instead of the engine.
pub struct BulkItem {
    pub object: ObjectId,
    pub key: Vec<u8>,
    pub iv: [u8; BLOCK_SIZE],
    /// The caller holds the ciphertext; the content is gone from the document.
    external: Option<usize>,
}

/// A document that is ready to be written protected: its strings are encrypted, its streams are not yet.
pub struct Sealed {
    handler: SecurityHandler,
    /// The object that describes the protection. It stays readable.
    entries: ObjectId,
    /// The vector of every stream that will be encrypted.
    vectors: BTreeMap<ObjectId, [u8; BLOCK_SIZE]>,
    pub bulk: Vec<BulkItem>,
}

/// AES-256 belongs to PDF 2.0. As qpdf and Acrobat do, the file says version 1.7 with the
/// extension level that announces it, which older readers accept. AES-128 needs version 1.6.
fn declare_version(document: &mut Document, algorithm: Algorithm) {
    let version: f32 = document.version.parse().unwrap_or(1.4);
    match algorithm {
        Algorithm::Aes256 => {
            if version < 1.7 {
                document.version = "1.7".to_string();
            }
            if version < 2.0 {
                if let Ok(catalog) = document.catalog_mut() {
                    if !catalog.has(b"Extensions") {
                        catalog.set("Extensions", dictionary! { "ADBE" => dictionary! { "BaseVersion" => "1.7", "ExtensionLevel" => 8 } });
                    }
                }
            }
        }
        Algorithm::Aes128 => {
            if version < 1.6 {
                document.version = "1.6".to_string();
            }
        }
    }
}

/// Prepare a document for being written protected.
///
/// Streams of `bulk_threshold` bytes or more are offered to the caller; with `None` there are none.
pub fn seal(document: &mut Document, seal: &Seal, env: &mut Env, bulk_threshold: Option<usize>) -> Outcome<Sealed> {
    // An earlier protection goes with the entries that described it.
    document.encryption_state = None;
    document.trailer.remove(b"Encrypt");
    // Objects are numbered without gaps: the table at the end of the file lists them all.
    document.renumber_objects();

    // The first part of the identifier stays, as it names the document; the second is new.
    let first: Vec<u8> = match first_file_id(document) {
        Some(first) => first,
        None => env.random_bytes::<16>().to_vec(),
    };
    let second: [u8; 16] = env.random_bytes();
    document.trailer.set(
        "ID",
        Object::Array(vec![Object::String(first.clone(), StringFormat::Hexadecimal), Object::String(second.to_vec(), StringFormat::Hexadecimal)]),
    );

    let bits = seal.permissions.bits();
    let handler = match seal.algorithm {
        Algorithm::Aes256 => SecurityHandler::aes256(&seal.user_password, &seal.owner_password, bits, env)?,
        Algorithm::Aes128 => SecurityHandler::aes128(&seal.user_password, &seal.owner_password, bits, &first)?,
    };
    declare_version(document, seal.algorithm);

    let mut vectors = BTreeMap::new();
    let mut bulk = Vec::new();
    for (&id, object) in document.objects.iter_mut() {
        let key = handler.object_key(id);
        match object {
            Object::Stream(stream) => {
                // A cross-reference stream is never encrypted, nor are the strings in its dictionary.
                if stream.dict.has_type(b"XRef") {
                    continue;
                }
                let keeps_content = crypt::opts_out(stream);
                crypt::encrypt_dictionary(&mut stream.dict, &key, env);
                if keeps_content {
                    continue;
                }
                let iv: [u8; BLOCK_SIZE] = env.random_bytes();
                vectors.insert(id, iv);
                if bulk_threshold.is_some_and(|threshold| stream.content.len() >= threshold) {
                    bulk.push(BulkItem { object: id, key, iv, external: None });
                }
            }
            other => crypt::encrypt_value(other, &key, env),
        }
    }
    // Added after the strings were encrypted: the entries that describe the protection stay readable.
    let entries = document.add_object(handler.dictionary.clone());
    document.trailer.set("Encrypt", entries);
    Ok(Sealed { handler, entries, vectors, bulk })
}

impl Sealed {
    /// The content of a stream that was offered to the caller, until the caller has taken it.
    pub fn bulk_plaintext<'a>(&self, document: &'a Document, index: usize) -> &'a [u8] {
        match self.bulk.get(index).filter(|item| item.external.is_none()).and_then(|item| document.objects.get(&item.object)) {
            Some(Object::Stream(stream)) => &stream.content,
            _ => &[],
        }
    }

    /// The caller has encrypted stream `index` and holds the ciphertext of `length` bytes. The
    /// content is let go here; when the file is written, the caller is told where its bytes belong.
    pub fn bulk_taken(&mut self, document: &mut Document, index: usize, length: usize) -> Outcome<()> {
        let item = self.bulk.get_mut(index).ok_or_else(|| EngineError::internal("no such stream"))?;
        let Some(Object::Stream(stream)) = document.objects.get_mut(&item.object) else {
            return Err(EngineError::internal("a stream to be encrypted has disappeared"));
        };
        if item.external.is_some() {
            return Err(EngineError::internal("a stream was encrypted twice"));
        }
        if length != crypt::padded_length(stream.content.len()) {
            return Err(EngineError::internal("the encrypted stream has the wrong length"));
        }
        stream.content = Vec::new();
        item.external = Some(length);
        Ok(())
    }

    /// Write the protected file. The document is used up: every stream is let go once it is written.
    pub fn write(&self, document: &mut Document, sink: &mut dyn Sink) -> Outcome<usize> {
        let mut writer = SinkWriter::new(sink);
        match self.write_to(document, &mut writer).and_then(|()| writer.send()) {
            Ok(()) => Ok(writer.written),
            Err(error) => Err(writer.failed(error)),
        }
    }

    fn write_to(&self, document: &mut Document, writer: &mut SinkWriter) -> std::io::Result<()> {
        let external: BTreeMap<ObjectId, (usize, usize)> =
            self.bulk.iter().enumerate().filter_map(|(index, item)| item.external.map(|length| (item.object, (index, length)))).collect();

        write!(writer, "%PDF-{}\n%\u{00E2}\u{00E3}\u{00CF}\u{00D3}\n", document.version)?;
        let size = document.objects.keys().map(|id| id.0).max().unwrap_or(0) as usize + 1;
        let mut offsets: Vec<Option<(usize, u16)>> = vec![None; size];
        for (&id, object) in document.objects.iter_mut() {
            offsets[id.0 as usize] = Some((writer.written, id.1));
            write!(writer, "{} {} obj\n", id.0, id.1)?;
            match (object, self.vectors.get(&id)) {
                (Object::Stream(stream), Some(iv)) if id != self.entries => {
                    let content = std::mem::take(&mut stream.content);
                    let held = external.get(&id).copied();
                    let encrypted = held.map_or_else(|| crypt::padded_length(content.len()), |(_, length)| length);
                    stream.dict.set("Length", (BLOCK_SIZE + encrypted) as i64);
                    lopdf::Writer::write_object(writer, &Object::Dictionary(std::mem::take(&mut stream.dict)))?;
                    writer.put(b"\nstream\n")?;
                    writer.put(iv)?;
                    match held {
                        Some((index, length)) => writer.external(index, length)?,
                        None => crypt::encrypt_in_pieces(&self.handler.object_key(id), iv, &content, |piece| writer.put(piece))?,
                    }
                    writer.put(b"\nendstream")?;
                }
                (other, _) => lopdf::Writer::write_object(writer, other)?,
            }
            writer.put(b"\nendobj\n")?;
        }

        let table = writer.written;
        write!(writer, "xref\n0 {size}\n0000000000 65535 f \n")?;
        for entry in offsets.iter().skip(1) {
            match entry {
                Some((offset, generation)) => write!(writer, "{offset:010} {generation:05} n \n")?,
                None => writer.put(b"0000000000 00000 f \n")?,
            }
        }
        let mut trailer = Dictionary::new();
        trailer.set("Size", size as i64);
        for key in [&b"Root"[..], b"Info", b"ID", b"Encrypt"] {
            if let Ok(value) = document.trailer.get(key) {
                trailer.set(key, value.clone());
            }
        }
        writer.put(b"trailer\n")?;
        lopdf::Writer::write_object(writer, &Object::Dictionary(trailer))?;
        write!(writer, "\nstartxref\n{table}\n%%EOF\n")?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_bits_match_the_standard() {
        assert_eq!(Permissions::everything().bits(), -4);
        let nothing =
            Permissions { printing: Printing::None, copying: false, modifying: false, annotating: false, form_filling: false, assembly: false, accessibility: true };
        // Bits 3, 4, 5, 6, 9, 11 and 12 cleared: what qpdf writes for "nothing allowed".
        assert_eq!(nothing.bits(), -3392);
        let low = Permissions { printing: Printing::Low, ..Permissions::everything() };
        assert_eq!(low.bits(), -2052);
    }

    #[test]
    fn permissions_are_read_back_from_their_bits() {
        let some = Permissions { printing: Printing::Low, copying: false, modifying: true, annotating: false, form_filling: true, assembly: false, accessibility: true };
        assert_eq!(Permissions::from_bits(some.bits(), 6), some);
        assert_eq!(Permissions::from_bits(-4, 4), Permissions::everything());
        assert!(Permissions::from_bits(-4, 4).is_everything());
        // The second revision: printing is printing, and filling in forms goes with annotating.
        let old = Permissions::from_bits(-64 | 0b0010_0100, 2);
        assert_eq!(old.printing, Printing::High);
        assert!(!old.copying && !old.modifying && old.annotating && old.form_filling && !old.assembly);
    }

    #[test]
    fn a_result_stays_as_protected_as_its_source() {
        let mut env = Env::seeded("keep");
        let restricted = Permissions { copying: false, ..Permissions::everything() }.bits();
        let lock = |opens_freely: bool, user: bool, owner: bool, password: &str, bits: i32| Lock {
            permission_bits: bits,
            revision: 6,
            opens_freely,
            user_matched: user,
            owner_matched: owner,
            password: password.to_string(),
        };

        // Only restricted: still only restricted, and nobody learns a password that lifts it.
        let (seal, note) = keep_protection(&lock(true, true, false, "", restricted), &mut env);
        assert!(seal.user_password.is_empty() && seal.owner_password.len() == 36 && !seal.permissions.copying);
        assert!(note.contains("restrictions"));

        // Opened with the password that opens it, and restricted: the same password opens the result.
        let (seal, note) = keep_protection(&lock(false, true, false, "open", restricted), &mut env);
        assert_eq!(seal.user_password, "open");
        assert_ne!(seal.owner_password, "open");
        assert!(note.contains("same password"));

        // Nothing was restricted: one password for everything, as before.
        let (seal, _) = keep_protection(&lock(false, true, true, "open", -4), &mut env);
        assert_eq!((seal.user_password.as_str(), seal.owner_password.as_str()), ("open", "open"));

        // Opened with the password that may change the restrictions.
        let (seal, _) = keep_protection(&lock(false, false, true, "boss", restricted), &mut env);
        assert_eq!((seal.user_password.as_str(), seal.owner_password.as_str()), ("boss", "boss"));
        assert_eq!(seal.algorithm, Algorithm::Aes256);
    }
}
