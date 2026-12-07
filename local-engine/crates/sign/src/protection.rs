//! How a PKCS#12 file is protected: the keys that are made from its password, the ciphers its
//! content is encrypted with, and the checksum over it.
//!
//! Two generations are read. The old one (PKCS #12 itself, RFC 7292 appendices B and C) makes
//! keys with a scheme of its own from SHA-1 and encrypts with Triple DES or RC2; Windows and
//! OpenSSL wrote nothing else for twenty years. The current one (PBES2, RFC 8018) makes keys
//! with PBKDF2 and encrypts with AES. Nothing here is ever used to protect anything: these are
//! the ways in, for a file the visitor already has.

use aes::cipher::block_padding::Pkcs7;
use aes::cipher::{BlockCipherDecrypt, BlockModeDecrypt, InnerIvInit, KeyInit};
use hmac::{Hmac, Mac};
use sha1::Sha1;
use sha2::{Digest, Sha224, Sha256, Sha384, Sha512};

use crate::der::{self, Malformed, Reader};

/// More rounds than this are not run: a file that asks for them would take minutes in a browser.
pub const MOST_ROUNDS: u64 = 20_000_000;

/// Why something that is protected could not be read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Problem {
    /// The data is not what it has to be.
    Malformed,
    /// A way of protecting that is not read here.
    Unsupported,
}

impl From<Malformed> for Problem {
    fn from(_: Malformed) -> Self {
        Problem::Malformed
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hash {
    Sha1,
    Sha224,
    Sha256,
    Sha384,
    Sha512,
}

macro_rules! with_hash {
    ($hash:expr, $digest:ident => $body:expr) => {
        match $hash {
            Hash::Sha1 => {
                type $digest = Sha1;
                $body
            }
            Hash::Sha224 => {
                type $digest = Sha224;
                $body
            }
            Hash::Sha256 => {
                type $digest = Sha256;
                $body
            }
            Hash::Sha384 => {
                type $digest = Sha384;
                $body
            }
            Hash::Sha512 => {
                type $digest = Sha512;
                $body
            }
        }
    };
}

impl Hash {
    /// The hash a digest algorithm names.
    pub fn of_digest(oid: &str) -> Option<Self> {
        Some(match oid {
            "1.3.14.3.2.26" => Hash::Sha1,
            "2.16.840.1.101.3.4.2.4" => Hash::Sha224,
            "2.16.840.1.101.3.4.2.1" => Hash::Sha256,
            "2.16.840.1.101.3.4.2.2" => Hash::Sha384,
            "2.16.840.1.101.3.4.2.3" => Hash::Sha512,
            _ => return None,
        })
    }

    /// The hash an HMAC names.
    pub fn of_hmac(oid: &str) -> Option<Self> {
        Some(match oid {
            "1.2.840.113549.2.7" => Hash::Sha1,
            "1.2.840.113549.2.8" => Hash::Sha224,
            "1.2.840.113549.2.9" => Hash::Sha256,
            "1.2.840.113549.2.10" => Hash::Sha384,
            "1.2.840.113549.2.11" => Hash::Sha512,
            _ => return None,
        })
    }

    /// How many bytes it gives.
    pub fn output(self) -> usize {
        match self {
            Hash::Sha1 => 20,
            Hash::Sha224 => 28,
            Hash::Sha256 => 32,
            Hash::Sha384 => 48,
            Hash::Sha512 => 64,
        }
    }

    /// How many bytes it takes in at a time.
    fn block(self) -> usize {
        match self {
            Hash::Sha1 | Hash::Sha224 | Hash::Sha256 => 64,
            Hash::Sha384 | Hash::Sha512 => 128,
        }
    }

    fn digest(self, parts: &[&[u8]]) -> Vec<u8> {
        with_hash!(self, D => {
            let mut hasher = D::new();
            parts.iter().for_each(|part| hasher.update(part));
            hasher.finalize().to_vec()
        })
    }

    /// Whether `expected` is the HMAC of `data` under `key`.
    fn hmac_is(self, key: &[u8], data: &[u8], expected: &[u8]) -> bool {
        with_hash!(self, D => {
            let Ok(mut mac) = <Hmac<D> as KeyInit>::new_from_slice(key) else { return false };
            mac.update(data);
            mac.verify_slice(expected).is_ok()
        })
    }

    fn pbkdf2(self, password: &[u8], salt: &[u8], rounds: u32, key: &mut [u8]) {
        with_hash!(self, D => pbkdf2::pbkdf2_hmac::<D>(password, salt, rounds, key))
    }
}

/// What a key that is made from the password is for (RFC 7292, appendix B.3).
#[derive(Debug, Clone, Copy)]
pub enum Purpose {
    Key = 1,
    Vector = 2,
    Checksum = 3,
}

/// The key derivation of PKCS #12 (RFC 7292, appendix B.2). `password` is the password as that
/// standard writes it: two bytes for every character, and two zero bytes at its end.
pub fn pkcs12_key(hash: Hash, purpose: Purpose, password: &[u8], salt: &[u8], rounds: u64, length: usize) -> Vec<u8> {
    let (u, v) = (hash.output(), hash.block());
    let filled = |source: &[u8]| -> Vec<u8> {
        if source.is_empty() {
            return Vec::new();
        }
        let length = v * source.len().div_ceil(v);
        source.iter().copied().cycle().take(length).collect()
    };
    let diversifier = vec![purpose as u8; v];
    let mut input = filled(salt);
    input.extend_from_slice(&filled(password));
    let mut key = Vec::with_capacity(length + u);
    while key.len() < length {
        let mut round = hash.digest(&[&diversifier, &input]);
        for _ in 1..rounds {
            round = hash.digest(&[&round]);
        }
        key.extend_from_slice(&round);
        if key.len() >= length {
            break;
        }
        // Every block of the input becomes itself plus the round's result plus one.
        let addend: Vec<u8> = round.iter().copied().cycle().take(v).collect();
        for block in input.chunks_exact_mut(v) {
            let mut carry = 1u16;
            for (digit, add) in block.iter_mut().zip(&addend).rev() {
                let sum = u16::from(*digit) + u16::from(*add) + carry;
                *digit = sum as u8;
                carry = sum >> 8;
            }
        }
    }
    key.truncate(length);
    key
}

/// A password in the forms the two generations make keys from.
#[derive(Debug, Clone)]
pub struct Password {
    /// As the current generation takes it: its bytes in UTF-8.
    pub plain: Vec<u8>,
    /// As PKCS #12 itself takes it.
    pub wide: Vec<u8>,
}

impl Password {
    /// The forms a password may have been used in when a file was written. All agree on the
    /// current generation; they differ in how the old one sees the password:
    ///
    /// 1. as the standard says - UTF-16, with two zero bytes at its end;
    /// 2. for no password at all, nothing whatsoever, which is what some programs take "no
    ///    password" to mean;
    /// 3. for a password beyond plain ASCII, every byte of its UTF-8 form as a character of its
    ///    own, as OpenSSL wrote it before version 1.1.
    pub fn forms(password: &str) -> Vec<Password> {
        let plain = password.as_bytes().to_vec();
        let standard: Vec<u8> = password.encode_utf16().chain([0]).flat_map(u16::to_be_bytes).collect();
        let mut forms = vec![Password { plain: plain.clone(), wide: standard }];
        if password.is_empty() {
            forms.push(Password { plain: plain.clone(), wide: Vec::new() });
        }
        if !password.is_ascii() {
            let widened: Vec<u8> = plain.iter().flat_map(|byte| [0, *byte]).chain([0, 0]).collect();
            forms.push(Password { plain, wide: widened });
        }
        forms
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cipher {
    /// Triple DES with three keys, or with two (the first is used again as the third).
    TripleDes { keys: usize },
    /// RC2 with a key of so many bits.
    Rc2 { bits: usize },
    /// AES with a key of so many bytes.
    Aes { key: usize },
}

impl Cipher {
    fn key_length(self) -> usize {
        match self {
            Cipher::TripleDes { keys } => keys * 8,
            Cipher::Rc2 { bits } => bits / 8,
            Cipher::Aes { key } => key,
        }
    }

    fn block(self) -> usize {
        match self {
            Cipher::Aes { .. } => 16,
            _ => 8,
        }
    }

    /// Undo CBC with the padding of PKCS #7. Nothing comes back when the key is not the right
    /// one - or, once in some hundred wrong keys, bytes that mean nothing.
    fn decrypt(self, key: &[u8], vector: &[u8], data: &[u8]) -> Option<Vec<u8>> {
        fn run<C: BlockCipherDecrypt>(cipher: C, vector: &[u8], data: &[u8]) -> Option<Vec<u8>> {
            let mut buffer = data.to_vec();
            let length = cbc::Decryptor::<C>::inner_iv_slice_init(cipher, vector).ok()?.decrypt_padded::<Pkcs7>(&mut buffer).ok()?.len();
            buffer.truncate(length);
            Some(buffer)
        }
        if data.is_empty() || data.len() % self.block() != 0 || vector.len() != self.block() || key.len() != self.key_length() {
            return None;
        }
        match self {
            Cipher::TripleDes { keys: 3 } => run(des::TdesEde3::new_from_slice(key).ok()?, vector, data),
            Cipher::TripleDes { .. } => run(des::TdesEde2::new_from_slice(key).ok()?, vector, data),
            Cipher::Rc2 { bits } => run(rc2::Rc2::new_with_eff_key_len(key, bits), vector, data),
            Cipher::Aes { key: 16 } => run(aes::Aes128::new_from_slice(key).ok()?, vector, data),
            Cipher::Aes { key: 24 } => run(aes::Aes192::new_from_slice(key).ok()?, vector, data),
            Cipher::Aes { .. } => run(aes::Aes256::new_from_slice(key).ok()?, vector, data),
        }
    }
}

/// How one piece of a file is encrypted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Scheme {
    /// The old generation: key and vector both come from the password, with SHA-1.
    Old { cipher: Cipher, salt: Vec<u8>, rounds: u64 },
    /// The current one: the key comes from PBKDF2, the vector stands in the file.
    Current { cipher: Cipher, vector: Vec<u8>, hash: Hash, salt: Vec<u8>, rounds: u64 },
}

fn rounds_of(parameters: &mut Reader) -> Result<u64, Problem> {
    match parameters.small_number()? {
        0 => Err(Problem::Malformed),
        rounds if rounds > MOST_ROUNDS => Err(Problem::Unsupported),
        rounds => Ok(rounds),
    }
}

/// What PBKDF2 is to be run with: salt, rounds and hash; and the length of the key, where the file names it.
fn pbkdf2_parameters(mut function: Reader) -> Result<(Vec<u8>, u64, Option<usize>, Hash), Problem> {
    if function.oid()? != "1.2.840.113549.1.5.12" {
        // Another way of making the key, such as scrypt.
        return Err(Problem::Unsupported);
    }
    let mut parameters = function.sequence()?;
    // The salt may also be named as coming from elsewhere, which nobody does.
    if parameters.peek() != Some(der::OCTET_STRING) {
        return Err(Problem::Unsupported);
    }
    let salt = parameters.octets()?.into_owned();
    let rounds = rounds_of(&mut parameters)?;
    let length = match parameters.peek() {
        Some(der::INTEGER) => Some(parameters.small_number()? as usize),
        _ => None,
    };
    let hash = if parameters.done() {
        Hash::Sha1
    } else {
        Hash::of_hmac(&parameters.sequence()?.oid()?).ok_or(Problem::Unsupported)?
    };
    Ok((salt, rounds, length, hash))
}

impl Scheme {
    /// Read how something is encrypted: an algorithm with its parameters, as it stands before
    /// every encrypted piece of a PKCS#12 file.
    pub fn read(mut algorithm: Reader) -> Result<Scheme, Problem> {
        let name = algorithm.oid()?;
        let old = |cipher: Cipher, mut algorithm: Reader| -> Result<Scheme, Problem> {
            let mut parameters = algorithm.sequence()?;
            let salt = parameters.octets()?.into_owned();
            let rounds = rounds_of(&mut parameters)?;
            Ok(Scheme::Old { cipher, salt, rounds })
        };
        match name.as_str() {
            "1.2.840.113549.1.12.1.3" => old(Cipher::TripleDes { keys: 3 }, algorithm),
            "1.2.840.113549.1.12.1.4" => old(Cipher::TripleDes { keys: 2 }, algorithm),
            "1.2.840.113549.1.12.1.5" => old(Cipher::Rc2 { bits: 128 }, algorithm),
            "1.2.840.113549.1.12.1.6" => old(Cipher::Rc2 { bits: 40 }, algorithm),
            "1.2.840.113549.1.5.13" => {
                let mut parameters = algorithm.sequence()?;
                let (salt, rounds, length, hash) = pbkdf2_parameters(parameters.sequence()?)?;
                let mut encryption = parameters.sequence()?;
                let cipher = match encryption.oid()?.as_str() {
                    "2.16.840.1.101.3.4.1.2" => Cipher::Aes { key: 16 },
                    "2.16.840.1.101.3.4.1.22" => Cipher::Aes { key: 24 },
                    "2.16.840.1.101.3.4.1.42" => Cipher::Aes { key: 32 },
                    "1.2.840.113549.3.7" => Cipher::TripleDes { keys: 3 },
                    _ => return Err(Problem::Unsupported),
                };
                let vector = encryption.octets()?.into_owned();
                if vector.len() != cipher.block() || length.is_some_and(|length| length != cipher.key_length()) {
                    return Err(Problem::Malformed);
                }
                Ok(Scheme::Current { cipher, vector, hash, salt, rounds })
            }
            // RC4, the single DES of PKCS #5 and whatever else there may be.
            _ => Err(Problem::Unsupported),
        }
    }

    /// Decrypt with the key the password gives. Nothing comes back when the password is not the right one.
    pub fn decrypt(&self, password: &Password, data: &[u8]) -> Option<Vec<u8>> {
        match self {
            Scheme::Old { cipher, salt, rounds } => {
                let key = pkcs12_key(Hash::Sha1, Purpose::Key, &password.wide, salt, *rounds, cipher.key_length());
                let vector = pkcs12_key(Hash::Sha1, Purpose::Vector, &password.wide, salt, *rounds, cipher.block());
                cipher.decrypt(&key, &vector, data)
            }
            Scheme::Current { cipher, vector, hash, salt, rounds } => {
                let mut key = vec![0u8; cipher.key_length()];
                hash.pbkdf2(&password.plain, salt, *rounds as u32, &mut key);
                cipher.decrypt(&key, vector, data)
            }
        }
    }
}

/// The checksum over the content of a PKCS#12 file, which only the right password gives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Checksum {
    hash: Hash,
    /// The key is made from the password as PKCS #12 itself does it - or, in files of the
    /// newest kind (RFC 9579), with PBKDF2 and this hash.
    current: Option<Hash>,
    salt: Vec<u8>,
    rounds: u64,
    key_length: usize,
    expected: Vec<u8>,
}

impl Checksum {
    /// Read the `MacData` of a file.
    pub fn read(mut data: Reader) -> Result<Checksum, Problem> {
        let mut digest = data.sequence()?;
        let mut algorithm = digest.sequence()?;
        let name = algorithm.oid()?;
        let expected = digest.octets()?.into_owned();
        let salt = data.octets()?.into_owned();
        // Left out, the number of rounds is one.
        let rounds = if data.done() { 1 } else { rounds_of(&mut data)? };
        if name == "1.2.840.113549.1.5.14" {
            // PBMAC1: the key comes from PBKDF2, and the file names everything itself. Its own
            // salt and rounds are the ones that count.
            let mut parameters = algorithm.sequence()?;
            let (salt, rounds, length, current) = pbkdf2_parameters(parameters.sequence()?)?;
            let hash = Hash::of_hmac(&parameters.sequence()?.oid()?).ok_or(Problem::Unsupported)?;
            // The length of the key has to be named here (RFC 9579, section 6).
            let key_length = length.ok_or(Problem::Malformed)?;
            if key_length == 0 || key_length > 1024 {
                return Err(Problem::Malformed);
            }
            return Ok(Checksum { hash, current: Some(current), salt, rounds, key_length, expected });
        }
        let hash = Hash::of_digest(&name).ok_or(Problem::Unsupported)?;
        Ok(Checksum { hash, current: None, salt, rounds, key_length: hash.output(), expected })
    }

    /// Whether this password is the one the content was written with.
    pub fn fits(&self, password: &Password, content: &[u8]) -> bool {
        let key = match self.current {
            Some(hash) => {
                let mut key = vec![0u8; self.key_length];
                hash.pbkdf2(&password.plain, &self.salt, self.rounds as u32, &mut key);
                key
            }
            None => pkcs12_key(self.hash, Purpose::Checksum, &password.wide, &self.salt, self.rounds, self.key_length),
        };
        self.hash.hmac_is(&key, content, &self.expected)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(text: &str) -> Vec<u8> {
        (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap()).collect()
    }

    #[test]
    fn a_password_in_its_forms() {
        let forms = Password::forms("ab");
        assert_eq!(forms.len(), 1);
        assert_eq!(forms[0].plain, b"ab");
        assert_eq!(forms[0].wide, [0, b'a', 0, b'b', 0, 0]);
        let none = Password::forms("");
        assert_eq!(none.iter().map(|form| form.wide.clone()).collect::<Vec<_>>(), vec![vec![0, 0], vec![]]);
        let beyond = Password::forms("é€😀");
        assert_eq!(beyond[0].wide, [0x00, 0xE9, 0x20, 0xAC, 0xD8, 0x3D, 0xDE, 0x00, 0, 0], "UTF-16, a character outside the first plane as two units");
        assert_eq!(beyond[1].wide, [0, 0xC3, 0, 0xA9, 0, 0xE2, 0, 0x82, 0, 0xAC, 0, 0xF0, 0, 0x9F, 0, 0x98, 0, 0x80, 0, 0]);
        assert_eq!(beyond[0].plain, "é€😀".as_bytes());
    }

    /// The vectors of RFC 6070 (SHA-1) and RFC 7914, section 11 (SHA-256).
    #[test]
    fn pbkdf2_gives_the_published_keys() {
        let mut key = [0u8; 20];
        Hash::Sha1.pbkdf2(b"password", b"salt", 4096, &mut key);
        assert_eq!(key.to_vec(), hex("4b007901b765489abead49d926f721d065a429c1"));
        let mut key = [0u8; 64];
        Hash::Sha256.pbkdf2(b"passwd", b"salt", 1, &mut key);
        assert_eq!(key.to_vec(), hex("55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783"));
    }

    /// RFC 4231, test case 2.
    #[test]
    fn hmac_gives_the_published_checksums() {
        assert!(Hash::Sha256.hmac_is(b"Jefe", b"what do ya want for nothing?", &hex("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843")));
        assert!(Hash::Sha512.hmac_is(
            b"Jefe",
            b"what do ya want for nothing?",
            &hex("164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737")
        ));
        assert!(!Hash::Sha256.hmac_is(b"Jefe", b"what do ya want for nothing!", &hex("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843")));
    }

    #[test]
    fn ciphers_refuse_what_cannot_be_theirs() {
        let cipher = Cipher::Aes { key: 32 };
        assert_eq!(cipher.decrypt(&[0; 32], &[0; 16], &[]), None);
        assert_eq!(cipher.decrypt(&[0; 32], &[0; 16], &[0; 17]), None, "not whole blocks");
        assert_eq!(cipher.decrypt(&[0; 16], &[0; 16], &[0; 16]), None, "a key of another length");
        assert_eq!(Cipher::TripleDes { keys: 3 }.decrypt(&[1; 24], &[0; 16], &[0; 16]), None, "a vector of another length");
    }

    #[test]
    fn schemes_are_read_and_the_unknown_ones_named() {
        // PBES2 with PBKDF2 (salt 8 bytes, 2048 rounds, HMAC with SHA-256) and AES-256 in CBC mode.
        let function = der::sequence(&[
            &der::oid("1.2.840.113549.1.5.12"),
            &der::sequence(&[&der::octet_string(&[1, 2, 3, 4, 5, 6, 7, 8]), &der::number(&[0x08, 0x00]), &der::sequence(&[&der::oid("1.2.840.113549.2.9"), &der::null()])]),
        ]);
        let encryption = der::sequence(&[&der::oid("2.16.840.1.101.3.4.1.42"), &der::octet_string(&[9; 16])]);
        let algorithm = [der::oid("1.2.840.113549.1.5.13"), der::sequence(&[&function, &encryption])].concat();
        assert_eq!(
            Scheme::read(Reader::new(&algorithm)),
            Ok(Scheme::Current { cipher: Cipher::Aes { key: 32 }, vector: vec![9; 16], hash: Hash::Sha256, salt: vec![1, 2, 3, 4, 5, 6, 7, 8], rounds: 2048 })
        );
        // The old generation: Triple DES.
        let algorithm = [der::oid("1.2.840.113549.1.12.1.3"), der::sequence(&[&der::octet_string(&[7; 8]), &der::number(&[1])])].concat();
        assert_eq!(Scheme::read(Reader::new(&algorithm)), Ok(Scheme::Old { cipher: Cipher::TripleDes { keys: 3 }, salt: vec![7; 8], rounds: 1 }));
        // RC4 is not read, and neither is a number of rounds nobody would wait for.
        let algorithm = [der::oid("1.2.840.113549.1.12.1.1"), der::sequence(&[&der::octet_string(&[7; 8]), &der::number(&[1])])].concat();
        assert_eq!(Scheme::read(Reader::new(&algorithm)), Err(Problem::Unsupported));
        let algorithm = [der::oid("1.2.840.113549.1.12.1.3"), der::sequence(&[&der::octet_string(&[7; 8]), &der::number(&[0x7F, 0xFF, 0xFF, 0xFF])])].concat();
        assert_eq!(Scheme::read(Reader::new(&algorithm)), Err(Problem::Unsupported));
        let algorithm = [der::oid("1.2.840.113549.1.12.1.3"), der::sequence(&[&der::octet_string(&[7; 8])])].concat();
        assert_eq!(Scheme::read(Reader::new(&algorithm)), Err(Problem::Malformed));
    }
}
