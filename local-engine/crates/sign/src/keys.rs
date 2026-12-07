//! The private key of a signer: reading it, and signing with it.
//!
//! Two kinds of key sign here: RSA, with the padding of PKCS #1 version 1.5 that every PDF reader
//! checks, and elliptic-curve keys on the curves P-256 and P-384 (ECDSA, with the one random
//! number it needs made from the key and the message, as RFC 6979 describes it, so that a weak
//! source of random numbers cannot give the key away). What is signed is always a SHA-256 digest.

use p256::ecdsa::signature::hazmat::PrehashSigner;
use paperloom_core::host::RandomSource;
use rsa::rand_core::{TryCryptoRng, TryRng};
use rsa::sha2::Sha256;
use rsa::traits::PublicKeyParts;
use rsa::{BoxedUint, Pkcs1v15Sign};

use crate::der::{self, Malformed, Reader};
use crate::x509::PublicKey;

/// The names of the two curves.
pub const P256: &str = "1.2.840.10045.3.1.7";
pub const P384: &str = "1.3.132.0.34";

/// An RSA key has at least this many bits, and at most that many.
const RSA_BITS: std::ops::RangeInclusive<usize> = 2048..=8192;

pub enum PrivateKey {
    Rsa(Box<rsa::PrivateKey>),
    P256(p256::ecdsa::SigningKey),
    P384(p384::ecdsa::SigningKey),
}

/// Why a key cannot be used.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeyProblem {
    Malformed,
    /// A key this tool does not sign with, in words a visitor can read.
    Unsupported(String),
}

impl From<Malformed> for KeyProblem {
    fn from(_: Malformed) -> Self {
        KeyProblem::Malformed
    }
}

fn bits(number: &[u8]) -> usize {
    match number.first() {
        Some(first) => number.len() * 8 - first.leading_zeros() as usize,
        None => 0,
    }
}

fn rsa_key(key: &[u8]) -> Result<PrivateKey, KeyProblem> {
    let mut numbers = Reader::new(key).sequence()?;
    if numbers.small_number()? != 0 {
        return Err(KeyProblem::Unsupported("an RSA key with more than two primes".to_string()));
    }
    let modulus = numbers.big_number()?;
    let public = numbers.big_number()?;
    let private = numbers.big_number()?;
    let first = numbers.big_number()?;
    let second = numbers.big_number()?;
    let size = bits(modulus);
    if !RSA_BITS.contains(&size) {
        return Err(KeyProblem::Unsupported(format!("an RSA key of {size} bits")));
    }
    // Every number in the width of the modulus; a prime in half of it would do, but the library asks for one width.
    let width = (size as u32).next_multiple_of(64);
    let number = |digits: &[u8]| BoxedUint::from_be_slice(digits, width).map_err(|_| KeyProblem::Malformed);
    let key = rsa::PrivateKey::from_components(number(modulus)?, number(public)?, number(private)?, vec![number(first)?, number(second)?]).map_err(|_| KeyProblem::Malformed)?;
    // The numbers have to belong together: a key that was put together wrongly would sign, and nobody could check it.
    key.validate().map_err(|_| KeyProblem::Malformed)?;
    Ok(PrivateKey::Rsa(Box::new(key)))
}

fn curve_key(key: &[u8], named: Option<String>) -> Result<PrivateKey, KeyProblem> {
    let mut parts = Reader::new(key).sequence()?;
    if parts.small_number()? != 1 {
        return Err(KeyProblem::Malformed);
    }
    let scalar = parts.octets()?;
    // The curve stands with the algorithm, or - in a key that was written on its own - here.
    let curve = match named {
        Some(curve) => curve,
        None => parts.explicit(0)?.oid()?,
    };
    // The number of the key in the full width of its curve: some programs leave out leading zeros.
    let in_width = |width: usize| -> Result<Vec<u8>, KeyProblem> {
        let digits = &scalar[scalar.iter().position(|digit| *digit != 0).unwrap_or(scalar.len())..];
        if digits.is_empty() || digits.len() > width {
            return Err(KeyProblem::Malformed);
        }
        let mut whole = vec![0u8; width - digits.len()];
        whole.extend_from_slice(digits);
        Ok(whole)
    };
    match curve.as_str() {
        P256 => p256::ecdsa::SigningKey::from_slice(&in_width(32)?).map(PrivateKey::P256).map_err(|_| KeyProblem::Malformed),
        P384 => p384::ecdsa::SigningKey::from_slice(&in_width(48)?).map(PrivateKey::P384).map_err(|_| KeyProblem::Malformed),
        "1.3.132.0.35" => Err(KeyProblem::Unsupported("an elliptic-curve key on P-521".to_string())),
        "1.3.132.0.10" => Err(KeyProblem::Unsupported("an elliptic-curve key on secp256k1".to_string())),
        _ => Err(KeyProblem::Unsupported("an elliptic-curve key on another curve".to_string())),
    }
}

impl PrivateKey {
    /// Read a private key as PKCS #8 stores it (`PrivateKeyInfo`).
    pub fn read(info: &[u8]) -> Result<PrivateKey, KeyProblem> {
        let mut info = Reader::new(info).sequence()?;
        info.small_number()?;
        let mut algorithm = info.sequence()?;
        let kind = algorithm.oid()?;
        let key = info.octets()?;
        match kind.as_str() {
            "1.2.840.113549.1.1.1" => rsa_key(&key),
            "1.2.840.10045.2.1" => {
                let named = if algorithm.peek() == Some(der::OID) { Some(algorithm.oid()?) } else { None };
                curve_key(&key, named)
            }
            "1.2.840.113549.1.1.10" => Err(KeyProblem::Unsupported("an RSA key that is restricted to PSS signatures".to_string())),
            "1.3.101.112" => Err(KeyProblem::Unsupported("an Ed25519 key".to_string())),
            "1.3.101.113" => Err(KeyProblem::Unsupported("an Ed448 key".to_string())),
            "1.2.840.10040.4.1" => Err(KeyProblem::Unsupported("a DSA key".to_string())),
            _ => Err(KeyProblem::Unsupported("a key of an unknown kind".to_string())),
        }
    }

    /// Whether this is the private key to a certificate's public key.
    pub fn belongs_to(&self, public: &PublicKey) -> bool {
        match (self, public) {
            (PrivateKey::Rsa(key), PublicKey::Rsa { modulus }) => {
                let own = key.as_public_key().n().to_be_bytes();
                let own = &own[own.iter().position(|digit| *digit != 0).unwrap_or(own.len())..];
                own == modulus.as_slice()
            }
            (PrivateKey::P256(key), PublicKey::Curve { curve, point }) => curve == P256 && key.verifying_key().to_sec1_point(false).as_bytes() == point.as_slice(),
            (PrivateKey::P384(key), PublicKey::Curve { curve, point }) => curve == P384 && key.verifying_key().to_sec1_point(false).as_bytes() == point.as_slice(),
            _ => false,
        }
    }

    /// The algorithm the signature is made with, as a signed message names it.
    pub fn signature_algorithm(&self) -> Vec<u8> {
        match self {
            // sha256WithRSAEncryption, which takes a parameter that says nothing.
            PrivateKey::Rsa(_) => der::sequence(&[&der::oid("1.2.840.113549.1.1.11"), &der::null()]),
            // ecdsa-with-SHA256, which takes none.
            PrivateKey::P256(_) | PrivateKey::P384(_) => der::sequence(&[&der::oid("1.2.840.10045.4.3.2")]),
        }
    }

    /// The most bytes a signature of this key can take.
    pub fn longest_signature(&self) -> usize {
        match self {
            PrivateKey::Rsa(key) => key.size(),
            // Two numbers of the size of the curve, each with one byte more when its first bit is set, and their wrapping.
            PrivateKey::P256(_) => 2 + 2 * (2 + 33),
            PrivateKey::P384(_) => 2 + 2 * (2 + 49),
        }
    }

    /// Sign a SHA-256 digest. `random` blinds the RSA operation against an observer of its
    /// timing; it has no part in the signature that comes out.
    pub fn sign(&self, digest: &[u8; 32], random: &mut dyn RandomSource) -> Option<Vec<u8>> {
        // The two numbers of an ECDSA signature, as a sequence of two integers.
        let pair = |numbers: &[u8]| -> Vec<u8> {
            let (r, s) = numbers.split_at(numbers.len() / 2);
            der::sequence(&[&der::number(r), &der::number(s)])
        };
        match self {
            PrivateKey::Rsa(key) => key.sign_with_rng(&mut Blinding(random), Pkcs1v15Sign::new::<Sha256>(), digest).ok(),
            PrivateKey::P256(key) => {
                let signature: p256::ecdsa::Signature = key.sign_prehash(digest).ok()?;
                Some(pair(&signature.to_bytes()))
            }
            PrivateKey::P384(key) => {
                let signature: p384::ecdsa::Signature = key.sign_prehash(digest).ok()?;
                Some(pair(&signature.to_bytes()))
            }
        }
    }
}

/// The engine's source of random bytes, as the RSA library takes one.
struct Blinding<'a>(&'a mut dyn RandomSource);

impl TryRng for Blinding<'_> {
    type Error = std::convert::Infallible;

    fn try_next_u32(&mut self) -> Result<u32, Self::Error> {
        let mut bytes = [0u8; 4];
        self.0.fill(&mut bytes);
        Ok(u32::from_le_bytes(bytes))
    }

    fn try_next_u64(&mut self) -> Result<u64, Self::Error> {
        let mut bytes = [0u8; 8];
        self.0.fill(&mut bytes);
        Ok(u64::from_le_bytes(bytes))
    }

    fn try_fill_bytes(&mut self, destination: &mut [u8]) -> Result<(), Self::Error> {
        self.0.fill(destination);
        Ok(())
    }
}

impl TryCryptoRng for Blinding<'_> {}
