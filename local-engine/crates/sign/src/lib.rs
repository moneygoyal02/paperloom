//! Sign PDF: a visible signature, a digital one, or both.
//!
//! - The **visible** signature - a picture or a text on a page - is the work of the editor
//!   (`paperloom_edit::place`), exactly as its tool Add signatures does it.
//! - The **digital** signature is made here, with the certificate and the private key the
//!   visitor brings as a PKCS#12 file (`pkcs12.rs`): a signed message in the form PDF readers
//!   expect (`cms.rs`), kept by a field of the document's form (`field.rs`) and written as an
//!   addition at the end of the file (`update.rs`), so that what was there stays byte for byte.
//!
//! What "the file" is depends on the job:
//!
//! - Nothing is placed on the pages: the file is the visitor's own, as it came. A signature
//!   it already carries stays valid; the new one stands beside it.
//! - Something is placed on the pages: the file is written anew with what was placed, as Add
//!   signatures writes it, and the signature is added to that. A file that is signed already
//!   is not taken for this: writing it anew would make the earlier signature invalid.
//!
//! The certificate, its password and the key are held for the one job and let go with it. No
//! time stamp from a service is asked for - that would be a request to another computer -, so
//! the signature carries the time the visitor's device says it is.

pub mod cms;
pub mod der;
pub mod field;
pub mod keys;
pub mod pkcs12;
pub mod protection;
pub mod untouched;
pub mod update;
pub mod x509;

#[cfg(test)]
mod tests;

use paperloom_core::lopdf::Document;
use paperloom_core::options::{find, items, opt_bool, opt_str, Options};
use paperloom_core::pdf::{load, open_pdf, readable_pages, save_pdf, tidy, OpenedPdf};
use paperloom_core::seal::seal;
use paperloom_core::session::{Context, Draft, Made, Picture, Tool};
use paperloom_core::text::ExtraFont;
use paperloom_core::tools::{one_file_only, open};
use paperloom_core::{plural, stem, EngineError, InputFile, Outcome, Value, PDF_MIME};
use paperloom_edit::place::Edit;

use crate::field::{Survey, Words};
use crate::pkcs12::{Identity, Refusal};
use crate::x509::Moment;

/// The version reported to the page, so that a report can say which engine produced it.
pub const SIGN_VERSION: &str = concat!("paperloom-sign ", env!("CARGO_PKG_VERSION"));

/// The name a certificate is handed in under.
pub const CERTIFICATE: &str = "certificate";

/// The room a file is given beyond its size when it is written to be signed: for the signature
/// and what comes with it, which for the longest chains of certificates is some tens of kilobytes.
const ROOM_TO_SPARE: usize = 96 * 1024;

/// Said of a signature that is a mark on a page and nothing more.
pub const ONLY_A_MARK: &str = "This is an electronic signature (a visible mark). Add a certificate to also apply a cryptographic digital signature.";

/// The tool with this name: Sign PDF, or one of the tools that put something on pages.
pub fn create(tool: &str, options: &Options, cx: &mut Context) -> Outcome<Box<dyn Tool>> {
    match tool {
        "sign-pdf" => Ok(Box::new(Sign::new(options)?)),
        other => paperloom_edit::create(other, options, cx),
    }
}

/// Whether a file carries a digital signature, as far as its bytes say it without being read:
/// the dictionary of a signature names the range of bytes it covers, and it is never packed
/// away or encrypted. (The page asks the same of a file that is only given a visible mark,
/// with the same few lines: src/engine/sign.ts.)
pub fn carries_signature(bytes: &[u8]) -> bool {
    const MARK: &[u8] = b"/ByteRange";
    bytes.windows(MARK.len()).any(|window| window == MARK)
}

/// The note for a signed file that is written anew.
pub fn earlier_signature_note(name: &str) -> String {
    format!(
        "“{name}” carried a digital signature. This task wrote the file anew, so a PDF reader will report that signature as invalid. To add a digital signature of your own beside it, sign with a certificate and place nothing on the pages."
    )
}

fn refused(name: &str, refusal: &Refusal, password_given: bool) -> EngineError {
    let message = match refusal {
        Refusal::NotPkcs12 => format!("“{name}” is not a certificate file this tool can read. It takes a PKCS#12 file (.p12 or .pfx), which holds a certificate together with its private key."),
        Refusal::WrongPassword if !password_given => format!("“{name}” is protected with a password. Enter the certificate password to sign with it."),
        Refusal::WrongPassword => format!("The certificate could not be opened: the password for “{name}” is not correct."),
        Refusal::Unsupported => format!("“{name}” is protected in a way this tool cannot read. Export the certificate again from the program it came from, with a password."),
        Refusal::NoKey => format!("“{name}” holds no private key. A signature needs the key that belongs to the certificate: export both together as a PKCS#12 file (.p12 or .pfx)."),
        Refusal::NoCertificate => format!("“{name}” holds a private key, but not the certificate that belongs to it."),
        Refusal::Key(kind) => format!("“{name}” holds {kind}, which this tool cannot sign with. It signs with RSA keys of 2048 bits or more, and with elliptic-curve keys on P-256 and P-384."),
    };
    let reason = match refusal {
        Refusal::NotPkcs12 => "not-pkcs12",
        Refusal::WrongPassword if !password_given => "password-required",
        Refusal::WrongPassword => "wrong-password",
        Refusal::Unsupported => "unsupported-protection",
        Refusal::NoKey => "no-key",
        Refusal::NoCertificate => "no-certificate",
        Refusal::Key(_) => "unsupported-key",
    };
    EngineError::new("INVALID_CERTIFICATE", message).with("file", name).with("reason", reason)
}

/// What is told about a signature that was made.
struct Signed {
    subject: String,
    field: String,
    locked: bool,
    expires: String,
}

pub struct Sign {
    /// The editor, for what is placed on the pages.
    edit: Edit,
    /// The job places something on the pages.
    places: bool,
    password: String,
    identity: Option<Identity>,
    words: Words,
    /// The time of the visitor's device, in universal time.
    now: Option<Moment>,
    files: usize,
    pages: usize,
    draft: Option<Draft>,
    file: Option<Made>,
    signature: Option<Signed>,
}

impl Sign {
    pub fn new(options: &Options) -> Outcome<Self> {
        let edit = Edit::new("add-signatures", options)?;
        let text = |key: &str, most: usize| -> Outcome<String> { Ok(opt_str(options, key, "", None, most)?.trim().to_string()) };
        // The time as PDF writes it, or none: a signature can do without.
        let date = opt_str(options, "now", "", None, 40).unwrap_or_default();
        let now = Moment::of_pdf_date(&date);
        Ok(Self {
            edit,
            places: !items(find(options, "elements")).is_empty(),
            password: opt_str(options, "certificatePassword", "", None, 200)?,
            identity: None,
            words: Words { signer: text("signerName", 120)?, reason: text("reason", 200)?, location: text("location", 200)?, date: now.map(|_| date), certify: opt_bool(options, "lockDocument", false) },
            now,
            files: 0,
            pages: 0,
            draft: None,
            file: None,
            signature: None,
        })
    }

    /// Write a document as a whole file, as every tool's result is written, and read that file
    /// again: what a signature is added to has to be known as it stands in its bytes.
    ///
    /// `came` is the size of the file the document was read from. The file that is written is
    /// about as large, and gets its room at once - with some to spare for the signature, so that
    /// it never has to move while it is held.
    fn written(cx: &mut Context, opened: OpenedPdf, came: usize) -> Outcome<(Vec<u8>, Document)> {
        let protection = cx.keep(&opened);
        let mut document = opened.document;
        tidy(&mut document);
        let mut bytes = Vec::with_capacity(came + came / 16 + ROOM_TO_SPARE);
        match &protection {
            Some(protection) => {
                seal(&mut document, protection, &mut cx.env, None)?.write(&mut document, &mut bytes)?;
            }
            None => {
                save_pdf(&mut document, &mut bytes)?;
            }
        }
        drop(document);
        let password = protection.as_ref().map(|protection| protection.user_password.as_str());
        let read = load(&bytes, password, false).map_err(|_| EngineError::internal("the file that was written could not be read again"))?;
        Ok((bytes, read))
    }

    fn sign(&mut self, cx: &mut Context, identity: Identity, input: InputFile) -> Outcome<Made> {
        let name = input.name.clone();
        let came = input.bytes.len();
        let (base, document, known) = if self.places {
            let mut file = open(cx, input, 0)?;
            if field::survey(file.document()).signed > 0 {
                return Err(EngineError::invalid(format!(
                    "“{name}” is signed digitally already. Anything placed on its pages would change the file and make that signature invalid. To add your digital signature beside it, sign with the certificate alone and place nothing on the pages."
                ))
                .with("file", name.as_str()));
            }
            self.edit.change(cx, &mut file, None)?;
            let (base, document) = Self::written(cx, file.opened, came)?;
            let known = field::survey(&document);
            (base, document, known)
        } else {
            let opened = open_pdf(&input, 0)?;
            cx.opened(&name, &opened);
            let known = field::survey(&opened.document);
            if known.certified == Some(1) {
                return Err(EngineError::new(
                    "UNSUPPORTED_FILE",
                    format!("“{name}” was certified by its signer, who allowed no further change. A signature cannot be added to it without breaking that certification."),
                )
                .with("file", name.as_str()));
            }
            if self.words.certify && known.signed > 0 {
                return Err(EngineError::invalid(format!(
                    "“{name}” is signed already, and a document can only be certified by its first signature. Switch off “Certify: forbid any further changes” to add your signature beside the earlier one."
                ))
                .with("file", name.as_str()));
            }
            if opened.repaired {
                // The file's own table of objects is not to be built on: it is written anew.
                let (base, document) = Self::written(cx, opened, came)?;
                let known = field::survey(&document);
                (base, document, known)
            } else {
                // The engine may have read the file through a copy with a changed trailer: the
                // signature is added to the file as it came.
                let mut bytes = input.bytes;
                let protection = opened.document.encryption_state.as_ref().and_then(|state| state.encrypt_object_id());
                let copy = protection.map_or(untouched::Copy::AsItCame, |object| untouched::restore(&mut bytes, object.0));
                if copy == untouched::Copy::Changed && known.signed > 0 {
                    return Err(EngineError::new(
                        "UNSUPPORTED_FILE",
                        format!("“{name}” is signed already, and protected in a way this tool can only read through a changed copy of the file. A signature added to that copy would make the earlier one invalid."),
                    )
                    .with("file", name.as_str()));
                }
                if let Some(lock) = &opened.lock {
                    cx.note(if lock.opens_freely {
                        "The result keeps the restrictions (permissions) of the original file."
                    } else {
                        "The result is protected with the same password as the original file."
                    });
                }
                if known.signed > 0 {
                    cx.note(format!(
                        "The file already carried {}. Yours was added after {}, and nothing of what was signed before was changed.",
                        plural(known.signed, "digital signature"),
                        if known.signed == 1 { "it" } else { "them" }
                    ));
                }
                (bytes, opened.document, known)
            }
        };

        let (pages, _) = readable_pages(&document);
        let first = *pages.first().ok_or_else(|| EngineError::internal("the document has no page"))?;
        self.pages = pages.len();
        let changes = field::changes(&document, first, &self.words, &known)?;
        let field_name = changes.field.clone();
        let shape = update::Shape::of(&document)?;
        // The document has said what there was to say: it is let go before the file grows.
        drop(document);
        cx.progress(0.75, "Applying the digital signature");
        let room = cms::longest(&identity, self.now.as_ref());
        let unsigned = update::add(base, &shape, changes, room, &mut cx.env)?;
        let signature = cms::sign(&identity, &unsigned.digest(), self.now.as_ref(), &mut *cx.env.random).ok_or_else(|| EngineError::internal("the key did not sign"))?;
        let bytes = unsigned.sign(&signature)?;

        let certificate = &identity.certificate;
        if let Some(now) = &self.now {
            if certificate.not_after < *now {
                cx.note("The signing certificate has expired; readers will flag the signature.");
            } else if certificate.not_before > *now {
                cx.note("The signing certificate is not valid yet; readers will flag the signature.");
            }
        }
        cx.note("The document carries a cryptographic signature. Any later change to the file will invalidate it.");
        self.signature = Some(Signed { subject: certificate.subject_shown(), field: field_name, locked: self.words.certify, expires: certificate.not_after.iso() });
        Ok(Made::new(format!("{}-signed.pdf", stem(&name)), PDF_MIME, bytes).with("pages", self.pages))
    }
}

impl Tool for Sign {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        if self.files > 0 {
            return Err(one_file_only());
        }
        self.files += 1;
        if let Some(identity) = self.identity.take() {
            self.file = Some(self.sign(cx, identity, input)?);
            return Ok(());
        }
        if !self.places {
            return Err(EngineError::new("NOTHING_TO_DO", "Place your signature on a page, or add a digital certificate, before signing."));
        }
        // A visible mark alone: the work of the editor, and its result.
        cx.note(ONLY_A_MARK);
        if carries_signature(&input.bytes) {
            cx.note(earlier_signature_note(&input.name));
        }
        let mut file = open(cx, input, 0)?;
        self.pages = file.page_count();
        self.edit.change(cx, &mut file, None)?;
        let protection = cx.keep(&file.opened);
        self.draft = Some(Draft { name: format!("{}-signed.pdf", stem(&file.name)), document: file.opened.document, pages: self.pages, extra: Vec::new(), seal: protection });
        Ok(())
    }

    fn asset(&mut self, _cx: &mut Context, key: &str, name: &str, picture: Picture) -> Outcome<()> {
        if key != CERTIFICATE {
            return self.edit.asset(key, name, picture);
        }
        // The file comes as it is; one that was taken for a picture and unpacked is none.
        let given = !self.password.is_empty();
        let Picture::Jpeg(mut bytes) = picture else { return Err(refused(name, &Refusal::NotPkcs12, given)) };
        let opened = pkcs12::open(&bytes, &self.password);
        bytes.fill(0);
        self.identity = Some(opened.map_err(|refusal| refused(name, &refusal, given))?);
        Ok(())
    }

    fn font_wanted(&self) -> Option<(&'static str, String)> {
        self.edit.font_wanted()
    }

    fn font(&mut self, font: Option<ExtraFont>) {
        self.edit.font(font);
    }

    fn next(&mut self, _cx: &mut Context) -> Outcome<Option<Draft>> {
        Ok(self.draft.take())
    }

    fn next_file(&mut self, _cx: &mut Context) -> Outcome<Option<Made>> {
        Ok(self.file.take())
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(one_file_only());
        }
        let placed = self.edit.end().into_iter().find(|(key, _)| key == "elements").map_or(Value::Map(Vec::new()), |(_, counts)| counts);
        let signature = match &self.signature {
            None => Value::Null,
            Some(made) => Value::Map(vec![
                ("subject".to_string(), Value::from(made.subject.as_str())),
                ("field".to_string(), Value::from(made.field.as_str())),
                ("locked".to_string(), Value::from(made.locked)),
                ("certificateExpires".to_string(), Value::from(made.expires.as_str())),
            ]),
        };
        Ok(vec![("pages".to_string(), Value::from(self.pages)), ("elements".to_string(), placed), ("digitalSignature".to_string(), signature)])
    }
}

/// What a module that holds this crate says it is made of.
pub fn version() -> String {
    format!("{}; {}; {}", paperloom_core::ENGINE_VERSION, paperloom_edit::EDIT_VERSION, SIGN_VERSION)
}

/// What is known about the signatures of a document that was read: for tests and for whoever looks into a file.
pub fn survey(document: &Document) -> Survey {
    field::survey(document)
}
