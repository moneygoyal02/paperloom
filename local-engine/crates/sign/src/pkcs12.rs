//! Reading a PKCS#12 file (.p12 / .pfx): the private key of a signer, the certificate that
//! belongs to it, and whatever other certificates the file brings (RFC 7292).
//!
//! The file is a box of bags. Some hold certificates, one holds the key; each may be encrypted
//! under the password in its own way (`protection.rs`), and a checksum over all of them tells
//! whether the password is the right one before anything is decrypted.

use crate::der::{self, Malformed, Reader};
use crate::keys::{KeyProblem, PrivateKey};
use crate::protection::{Checksum, Password, Problem, Scheme};
use crate::x509::Certificate;

const DATA: &str = "1.2.840.113549.1.7.1";
const ENCRYPTED_DATA: &str = "1.2.840.113549.1.7.6";
const KEY_BAG: &str = "1.2.840.113549.1.12.10.1.1";
const SHROUDED_KEY_BAG: &str = "1.2.840.113549.1.12.10.1.2";
const CERTIFICATE_BAG: &str = "1.2.840.113549.1.12.10.1.3";
const NESTED_BAGS: &str = "1.2.840.113549.1.12.10.1.6";
const X509_CERTIFICATE: &str = "1.2.840.113549.1.9.22.1";

/// Bags inside bags are followed this deep.
const DEPTH: usize = 8;
/// So many bags at most are looked at.
const MOST_BAGS: usize = 4096;

/// What a signer brings.
pub struct Identity {
    pub key: PrivateKey,
    pub certificate: Certificate,
    /// The other certificates of the file, in its order: usually those of the issuers.
    pub others: Vec<Certificate>,
}

/// Why a file gives no identity.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// Not a PKCS#12 file, or one that is damaged.
    NotPkcs12,
    WrongPassword,
    /// Protected in a way that is not read here.
    Unsupported,
    /// Certificates, but no private key.
    NoKey,
    /// A key, but no certificate that belongs to it.
    NoCertificate,
    /// A key this tool does not sign with: what kind of key it is.
    Key(String),
}

impl From<Malformed> for Refusal {
    fn from(_: Malformed) -> Self {
        Refusal::NotPkcs12
    }
}

impl From<Problem> for Refusal {
    fn from(problem: Problem) -> Self {
        match problem {
            Problem::Malformed => Refusal::NotPkcs12,
            Problem::Unsupported => Refusal::Unsupported,
        }
    }
}

/// What the bags of a file hold.
#[derive(Default)]
struct Found {
    /// Private keys as PKCS #8 stores them.
    keys: Vec<Vec<u8>>,
    certificates: Vec<Vec<u8>>,
    bags: usize,
}

impl Drop for Found {
    fn drop(&mut self) {
        // A key that was decrypted does not stay behind in memory that is given back.
        self.keys.iter_mut().for_each(|key| key.fill(0));
    }
}

/// How a piece of the file could not be decrypted.
enum Undone {
    /// The password does not open it.
    Password,
    Refused(Refusal),
}

impl From<Malformed> for Undone {
    fn from(_: Malformed) -> Self {
        Undone::Refused(Refusal::NotPkcs12)
    }
}

impl From<Problem> for Undone {
    fn from(problem: Problem) -> Self {
        Undone::Refused(problem.into())
    }
}

fn bags(mut contents: Reader, password: &Password, found: &mut Found, depth: usize) -> Result<(), Undone> {
    if depth > DEPTH {
        return Err(Malformed.into());
    }
    while !contents.done() {
        found.bags += 1;
        if found.bags > MOST_BAGS {
            return Err(Malformed.into());
        }
        let mut bag = contents.sequence()?;
        let kind = bag.oid()?;
        let mut value = bag.explicit(0)?;
        match kind.as_str() {
            KEY_BAG => found.keys.push(value.expect(der::SEQUENCE)?.whole.to_vec()),
            SHROUDED_KEY_BAG => {
                let mut shrouded = value.sequence()?;
                let scheme = Scheme::read(shrouded.sequence()?)?;
                let encrypted = shrouded.octets()?;
                let mut key = scheme.decrypt(password, &encrypted).ok_or(Undone::Password)?;
                // What a wrong key leaves is, once in some hundred times, padded like the real thing.
                if Reader::new(&key).sequence().is_err() {
                    key.fill(0);
                    return Err(Undone::Password);
                }
                found.keys.push(key);
            }
            CERTIFICATE_BAG => {
                let mut certificate = value.sequence()?;
                if certificate.oid()? == X509_CERTIFICATE {
                    found.certificates.push(certificate.explicit(0)?.octets()?.into_owned());
                }
            }
            NESTED_BAGS => bags(value.sequence()?, password, found, depth + 1)?,
            // Lists of revoked certificates, secrets of other kinds: of no use to a signature.
            _ => {}
        }
    }
    Ok(())
}

/// Everything the parts of the file hold, opened with one form of the password.
fn contents(safe: &[u8], password: &Password) -> Result<Found, Undone> {
    let mut found = Found::default();
    let mut parts = Reader::new(safe).sequence()?;
    while !parts.done() {
        let mut part = parts.sequence()?;
        let kind = part.oid()?;
        let mut content = part.explicit(0)?;
        match kind.as_str() {
            DATA => {
                let plain = content.octets()?;
                bags(Reader::new(&plain).sequence()?, password, &mut found, 0)?;
            }
            ENCRYPTED_DATA => {
                let mut encrypted = content.sequence()?;
                encrypted.small_number()?;
                let mut info = encrypted.sequence()?;
                if info.oid()? != DATA {
                    return Err(Malformed.into());
                }
                let scheme = Scheme::read(info.sequence()?)?;
                // The encrypted bytes: as they are, or in pieces.
                let Some(held) = info.optional(der::context_simple(0))?.or(info.optional(der::context(0))?) else { continue };
                let data = der::octets(held)?;
                let plain = scheme.decrypt(password, &data).ok_or(Undone::Password)?;
                let Ok(inner) = Reader::new(&plain).sequence() else { return Err(Undone::Password) };
                bags(inner, password, &mut found, 0)?;
            }
            // Encrypted for the holder of another key instead of under a password.
            _ => return Err(Undone::Refused(Refusal::Unsupported)),
        }
    }
    Ok(found)
}

/// Open a PKCS#12 file with its password.
pub fn open(bytes: &[u8], password: &str) -> Result<Identity, Refusal> {
    let mut file = Reader::new(bytes).sequence()?;
    if file.small_number()? != 3 {
        return Err(Refusal::NotPkcs12);
    }
    let mut safe = file.sequence()?;
    if safe.oid()? != DATA {
        // Sealed with a signature of its own instead of a checksum under the password.
        return Err(Refusal::Unsupported);
    }
    let safe = safe.explicit(0)?.octets()?;
    let checksum = if file.done() { None } else { Some(Checksum::read(file.sequence()?)?) };

    let forms = Password::forms(password);
    let mut opened = None;
    for form in &forms {
        // With a checksum, only the form of the password that gives it is tried on the content.
        if checksum.as_ref().is_some_and(|checksum| !checksum.fits(form, &safe)) {
            continue;
        }
        match contents(&safe, form) {
            Ok(found) => {
                opened = Some(found);
                break;
            }
            Err(Undone::Password) => continue,
            Err(Undone::Refused(refusal)) => return Err(refusal),
        }
    }
    let found = opened.ok_or(Refusal::WrongPassword)?;

    let certificates: Vec<Certificate> = found.certificates.iter().filter_map(|der| Certificate::read(der).ok()).collect();
    if found.keys.is_empty() {
        return Err(if found.certificates.is_empty() { Refusal::NotPkcs12 } else { Refusal::NoKey });
    }
    let mut unusable = None;
    for info in &found.keys {
        let key = match PrivateKey::read(info) {
            Ok(key) => key,
            Err(KeyProblem::Unsupported(kind)) => {
                unusable.get_or_insert(Refusal::Key(kind));
                continue;
            }
            Err(KeyProblem::Malformed) => {
                unusable.get_or_insert(Refusal::NotPkcs12);
                continue;
            }
        };
        if let Some(own) = certificates.iter().position(|certificate| key.belongs_to(&certificate.key)) {
            let mut others = certificates;
            let certificate = others.remove(own);
            // The same certificate twice is of no use to anybody.
            let mut seen: Vec<Vec<u8>> = vec![certificate.der.clone()];
            others.retain(|other| {
                let fresh = !seen.contains(&other.der);
                if fresh {
                    seen.push(other.der.clone());
                }
                fresh
            });
            return Ok(Identity { key, certificate, others });
        }
        unusable.get_or_insert(Refusal::NoCertificate);
    }
    Err(unusable.unwrap_or(Refusal::NoCertificate))
}
