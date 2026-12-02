//! Protect PDF: a password to open the file, and optionally an owner password with permissions.

use lopdf::{dictionary, Document, Object};

use crate::crypt::{self, Algorithm, BulkItem, SecurityHandler, BLOCK_SIZE};
use crate::error::{EngineError, Outcome};
use crate::host::Env;
use crate::options::{opt_bool, opt_str, Options};
use crate::pdf::{compress_plain_streams, first_file_id, open_pdf, repaired_note, save_pdf};
use crate::{stem, InputFile, JobResult, Output, OutputNames, Value};
use lopdf::StringFormat;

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

#[derive(Debug, Clone)]
pub struct ProtectOptions {
    pub user_password: String,
    pub owner_password: String,
    pub algorithm: Algorithm,
    pub permissions: Permissions,
}

impl ProtectOptions {
    pub fn from_options(options: &Options) -> Outcome<Self> {
        let user_password = opt_str(options, "password", "", None, 200)?;
        if user_password.is_empty() {
            return Err(EngineError::invalid("Enter a password."));
        }
        if user_password.chars().count() > 127 {
            return Err(EngineError::invalid("A password can be at most 127 characters long."));
        }
        let owner_password = match opt_str(options, "ownerPassword", "", None, 200)? {
            owner if owner.is_empty() => user_password.clone(),
            owner => owner,
        };
        let algorithm = match opt_str(options, "encryption", "aes256", Some(&["aes256", "aes128"]), 20)?.as_str() {
            "aes128" => Algorithm::Aes128,
            _ => Algorithm::Aes256,
        };
        // Permissions only mean something when the owner password differs from the one that opens the file.
        let permissions =
            if owner_password != user_password { Permissions::from_options(options, true)? } else { Permissions::everything() };
        crypt::check_passwords(algorithm, &user_password, &owner_password)?;
        Ok(Self { user_password, owner_password, algorithm, permissions })
    }
}

struct Prepared {
    name: String,
    document: Document,
    pages: usize,
    bulk: Vec<BulkItem>,
}

/// Files are protected one at a time: `prepare`, then the large streams (by the caller or here),
/// then `finish_file`.
pub struct ProtectJob {
    options: ProtectOptions,
    env: Env,
    expected: usize,
    names: OutputNames,
    outputs: Vec<Output>,
    repaired: Vec<String>,
    current: Option<Prepared>,
}

impl ProtectJob {
    pub fn new(options: ProtectOptions, expected: usize, env: Env) -> Self {
        Self { options, env, expected, names: OutputNames::default(), outputs: Vec::new(), repaired: Vec::new(), current: None }
    }

    /// Read a file and encrypt everything in it except the streams of `bulk_threshold` bytes or
    /// more. With `None` the whole file is encrypted here.
    pub fn prepare(&mut self, input: InputFile, bulk_threshold: Option<usize>) -> Outcome<()> {
        if self.current.is_some() {
            return Err(EngineError::internal("the previous file has not been finished"));
        }
        let opened = open_pdf(&input, self.outputs.len())?;
        let name = input.name;
        drop(input.bytes);
        if opened.repaired {
            self.repaired.push(name.clone());
        }
        let pages = opened.pages.len();
        let mut document = opened.document;

        // The file is written anew, so an earlier protection goes and whatever nothing refers to with it.
        document.encryption_state = None;
        document.trailer.remove(b"Encrypt");
        document.prune_objects();
        // Before anything is encrypted: encrypted data cannot be compressed any more.
        compress_plain_streams(&mut document);

        // The first part of the identifier stays, as it names the document; the second is new.
        let first: Vec<u8> = match first_file_id(&document) {
            Some(first) => first,
            None => self.env.random_bytes::<16>().to_vec(),
        };
        let second: [u8; 16] = self.env.random_bytes();
        document.trailer.set(
            "ID",
            Object::Array(vec![
                Object::String(first.clone(), StringFormat::Hexadecimal),
                Object::String(second.to_vec(), StringFormat::Hexadecimal),
            ]),
        );

        let bits = self.options.permissions.bits();
        let handler = match self.options.algorithm {
            Algorithm::Aes256 => SecurityHandler::aes256(&self.options.user_password, &self.options.owner_password, bits, &mut self.env)?,
            Algorithm::Aes128 => SecurityHandler::aes128(&self.options.user_password, &self.options.owner_password, bits, &first)?,
        };
        declare_version(&mut document, self.options.algorithm);

        let bulk = crypt::encrypt_objects(&mut document, &handler, &mut self.env, bulk_threshold);
        // Added after the others were encrypted: the dictionary that describes the encryption stays readable.
        let encrypt_id = document.add_object(handler.dictionary);
        document.trailer.set("Encrypt", encrypt_id);

        self.current = Some(Prepared { name, document, pages, bulk });
        Ok(())
    }

    /// How many streams of the current file were left for the caller.
    pub fn bulk_count(&self) -> usize {
        self.current.as_ref().map_or(0, |current| current.bulk.len())
    }

    pub fn bulk_key(&self, index: usize) -> &[u8] {
        self.current.as_ref().and_then(|current| current.bulk.get(index)).map_or(&[], |item| &item.key)
    }

    pub fn bulk_iv(&self, index: usize) -> [u8; BLOCK_SIZE] {
        self.current.as_ref().and_then(|current| current.bulk.get(index)).map_or([0; BLOCK_SIZE], |item| item.iv)
    }

    pub fn bulk_plaintext(&self, index: usize) -> &[u8] {
        match self.current.as_ref() {
            Some(current) => current.bulk.get(index).map_or(&[], |item| crypt::bulk_plaintext(&current.document, item)),
            None => &[],
        }
    }

    /// Hand in the ciphertext of a stream: AES-CBC with PKCS#7 padding under its key and vector.
    pub fn bulk_store(&mut self, index: usize, ciphertext: &[u8]) -> Outcome<()> {
        let current = self.current.as_mut().ok_or_else(|| EngineError::internal("no file is being protected"))?;
        let item = current.bulk.get_mut(index).ok_or_else(|| EngineError::internal("no such stream"))?;
        crypt::store_bulk(&mut current.document, item, ciphertext)
    }

    /// Encrypt a stream that was left for the caller with the implementation of this engine.
    pub fn bulk_encrypt_locally(&mut self, index: usize) -> Outcome<()> {
        let current = self.current.as_mut().ok_or_else(|| EngineError::internal("no file is being protected"))?;
        let item = current.bulk.get_mut(index).ok_or_else(|| EngineError::internal("no such stream"))?;
        crypt::encrypt_bulk_locally(&mut current.document, item)
    }

    pub fn finish_file(&mut self) -> Outcome<()> {
        let mut current = self.current.take().ok_or_else(|| EngineError::internal("no file is being protected"))?;
        if current.bulk.iter().any(|item| !item.done) {
            return Err(EngineError::internal(format!("“{}” could not be encrypted.", current.name)));
        }
        let bytes = save_pdf(&mut current.document)?;
        drop(current.document);
        let name = self.names.unique(&format!("{}-protected.pdf", stem(&current.name)));
        self.outputs.push(Output::pdf(name, bytes, current.pages));
        let total = self.expected.max(self.outputs.len());
        self.env
            .report(0.98 * self.outputs.len() as f64 / total as f64, &format!("Protected {} of {} files", self.outputs.len(), total));
        Ok(())
    }

    /// How many files are finished.
    pub fn finished_count(&self) -> usize {
        self.outputs.len()
    }

    /// The bytes of the file that was finished last. They leave the engine; the result of the job
    /// still describes the file.
    pub fn take_finished(&mut self) -> Vec<u8> {
        self.outputs.last_mut().map(Output::take).unwrap_or_default()
    }

    pub fn finish(mut self) -> Outcome<JobResult> {
        if self.current.is_some() {
            return Err(EngineError::internal("a file has not been finished"));
        }
        if self.outputs.is_empty() {
            return Err(EngineError::invalid("Add at least one PDF file."));
        }
        self.env.report(1.0, "Done");
        Ok(JobResult {
            stats: vec![
                ("files".to_string(), Value::from(self.outputs.len())),
                ("encryption".to_string(), Value::from(self.options.algorithm.label())),
                ("permissions".to_string(), self.options.permissions.describe()),
            ],
            notes: repaired_note(&self.repaired).into_iter().collect(),
            outputs: self.outputs,
        })
    }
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
    fn options_are_checked_like_before() {
        let read = |entries: &[(&str, Value)]| {
            let options: Vec<(String, Value)> = entries.iter().map(|(key, value)| (key.to_string(), value.clone())).collect();
            ProtectOptions::from_options(&options)
        };
        assert_eq!(read(&[]).unwrap_err().message, "Enter a password.");
        assert_eq!(read(&[("password", Value::from("x".repeat(128)))]).unwrap_err().message, "A password can be at most 127 characters long.");
        let same = read(&[("password", Value::from("open")), ("allowCopying", Value::Bool(false))]).unwrap();
        assert_eq!(same.owner_password, "open");
        assert_eq!(same.permissions, Permissions::everything(), "without an owner password nothing can be restricted");
        let restricted =
            read(&[("password", Value::from("open")), ("ownerPassword", Value::from("boss")), ("allowCopying", Value::Bool(false)), ("allowPrinting", Value::from("low"))])
                .unwrap();
        assert!(!restricted.permissions.copying && restricted.permissions.modifying);
        assert_eq!(restricted.permissions.printing, Printing::Low);
        let unstorable = read(&[("password", Value::from("pässwörd €")), ("encryption", Value::from("aes128"))]).unwrap_err();
        assert_eq!(unstorable.message, "The open password contains characters that AES-128 cannot store. Choose AES-256 instead.");
        assert!(read(&[("password", Value::from("pässwörd €"))]).is_ok());
    }
}
