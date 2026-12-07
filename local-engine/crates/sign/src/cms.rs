//! The signature itself, in the form PDF readers expect: a signed message of the Cryptographic
//! Message Syntax (RFC 5652) that does not carry what it signs ("detached") - what it signs is
//! the PDF around it.
//!
//! The signer signs a short list of statements rather than the document's digest alone: what
//! kind of content was signed, its digest, when (by the signer's own clock), with which
//! algorithms, and with which certificate - so that none of these can be exchanged afterwards
//! (RFC 5035 for the certificate, RFC 6211 for the algorithms). The list is written in DER, the
//! one form its bytes can have, and those bytes are what the key signs.

use paperloom_core::host::RandomSource;
use sha2::{Digest, Sha256};

use crate::der;
use crate::pkcs12::Identity;
use crate::x509::Moment;

const SIGNED_DATA: &str = "1.2.840.113549.1.7.2";
const DATA: &str = "1.2.840.113549.1.7.1";
const SHA_256: &str = "2.16.840.1.101.3.4.2.1";
const CONTENT_TYPE: &str = "1.2.840.113549.1.9.3";
const MESSAGE_DIGEST: &str = "1.2.840.113549.1.9.4";
const SIGNING_TIME: &str = "1.2.840.113549.1.9.5";
const ALGORITHM_PROTECTION: &str = "1.2.840.113549.1.9.52";
const SIGNING_CERTIFICATE_V2: &str = "1.2.840.113549.1.9.16.2.47";

fn sha256() -> Vec<u8> {
    der::sequence(&[&der::oid(SHA_256), &der::null()])
}

fn attribute(kind: &str, value: &[u8]) -> Vec<u8> {
    der::sequence(&[&der::oid(kind), &der::value(der::SET, value)])
}

/// A time as a signed message writes it: two digits for the year from 1950 to 2049, four otherwise.
fn time(moment: &Moment) -> Vec<u8> {
    let rest = format!("{:02}{:02}{:02}{:02}{:02}Z", moment.month, moment.day, moment.hour, moment.minute, moment.second);
    if (1950..2050).contains(&moment.year) {
        der::value(der::UTC_TIME, format!("{:02}{rest}", moment.year % 100).as_bytes())
    } else {
        der::value(der::GENERALIZED_TIME, format!("{:04}{rest}", moment.year).as_bytes())
    }
}

/// The statements the signer signs, each as one member of a set.
fn statements(identity: &Identity, digest: &[u8; 32], at: Option<&Moment>) -> Vec<Vec<u8>> {
    let certificate = &identity.certificate;
    // Which certificate: its digest, and its issuer with the number the issuer gave it.
    let issuer = der::sequence(&[&der::value(der::context(4), &certificate.issuer)]);
    let named = der::sequence(&[&issuer, &der::value(der::INTEGER, &certificate.serial)]);
    let which = der::sequence(&[&der::sequence(&[&der::sequence(&[&der::octet_string(&Sha256::digest(&certificate.der)), &named])])]);
    // Which algorithms: the digest, and - numbered 1 - the signature.
    let signature_algorithm = identity.key.signature_algorithm();
    let renumbered = der::value(der::context(1), &signature_algorithm[2..]);
    debug_assert!(signature_algorithm.len() < 130, "the algorithm is short enough for a length of one byte");
    let mut members = vec![
        attribute(CONTENT_TYPE, &der::oid(DATA)),
        attribute(MESSAGE_DIGEST, &der::octet_string(digest)),
        attribute(ALGORITHM_PROTECTION, &der::sequence(&[&sha256(), &renumbered])),
        attribute(SIGNING_CERTIFICATE_V2, &which),
    ];
    if let Some(at) = at {
        members.push(attribute(SIGNING_TIME, &time(at)));
    }
    members
}

/// The signed message for a document with this digest. `signature` makes the signature over
/// the digest of the statements - or stands in for it, where only the size is asked for.
fn message(identity: &Identity, digest: &[u8; 32], at: Option<&Moment>, signature: impl FnOnce(&[u8; 32]) -> Option<Vec<u8>>) -> Option<Vec<u8>> {
    let certificate = &identity.certificate;
    // What is signed is the set of statements as a set; inside the message it carries a number instead.
    let signed = der::set_of(statements(identity, digest, at));
    let to_sign: [u8; 32] = Sha256::digest(&signed).into();
    let mut numbered = signed;
    numbered[0] = der::context(0);

    let signer = der::sequence(&[
        &der::number(&[1]),
        &der::sequence(&[&certificate.issuer, &der::value(der::INTEGER, &certificate.serial)]),
        &sha256(),
        &numbered,
        &identity.key.signature_algorithm(),
        &der::octet_string(&signature(&to_sign)?),
    ]);
    let mut certificates = certificate.der.clone();
    identity.others.iter().for_each(|other| certificates.extend_from_slice(&other.der));
    let signed_data = der::sequence(&[
        &der::number(&[1]),
        &der::value(der::SET, &sha256()),
        &der::sequence(&[&der::oid(DATA)]),
        &der::value(der::context(0), &certificates),
        &der::value(der::SET, &signer),
    ]);
    Some(der::sequence(&[&der::oid(SIGNED_DATA), &der::value(der::context(0), &signed_data)]))
}

/// The most bytes the signed message of this signer can take: the room to keep for it in a file.
pub fn longest(identity: &Identity, at: Option<&Moment>) -> usize {
    let room = identity.key.longest_signature();
    message(identity, &[0; 32], at, |_| Some(vec![0xFF; room])).map_or(0, |message| message.len())
}

/// Sign a document with this SHA-256 digest. Nothing comes back when the key refuses to sign.
pub fn sign(identity: &Identity, digest: &[u8; 32], at: Option<&Moment>, random: &mut dyn RandomSource) -> Option<Vec<u8>> {
    message(identity, digest, at, |to_sign| identity.key.sign(to_sign, random))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_in_two_and_four_digits() {
        let moment = Moment { year: 2026, month: 12, day: 6, hour: 15, minute: 20, second: 53 };
        assert_eq!(time(&moment), der::value(der::UTC_TIME, b"261206152053Z"));
        let late = Moment { year: 2050, ..moment };
        assert_eq!(time(&late), der::value(der::GENERALIZED_TIME, b"20501206152053Z"));
        let early = Moment { year: 1949, ..moment };
        assert_eq!(time(&early), der::value(der::GENERALIZED_TIME, b"19491206152053Z"));
    }
}
