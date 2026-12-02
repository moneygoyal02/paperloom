//! Writing password protection: the standard security handler of PDF in its two current forms,
//! revision 6 with AES-256 and revision 4 with AES-128.
//!
//! The file is encrypted object by object. Strings and small streams are encrypted here. Large
//! streams can be left for the caller to encrypt with the browser's own AES, which is many times
//! faster than AES inside WebAssembly; the key and the initialisation vector of each are handed out
//! for that. Both routes give the same bytes, because the vectors are drawn before either runs.
//!
//! References: ISO 32000-2:2020, section 7.6 (algorithms 2.A, 2.B, 8, 9, 10) and ISO 32000-1:2008,
//! section 7.6.3 (algorithms 1 to 5).

use aes::cipher::block_padding::Pkcs7;
use aes::cipher::{BlockModeDecrypt, BlockModeEncrypt, KeyInit, KeyIvInit};
use lopdf::{Dictionary, Document, Object, ObjectId, StringFormat};
use md5::{Digest as _, Md5};
use sha2::{Sha256, Sha384, Sha512};

use crate::error::{EngineError, Outcome};
use crate::host::Env;

type Aes128CbcEncryptor = cbc::Encryptor<aes::Aes128>;
type Aes256CbcEncryptor = cbc::Encryptor<aes::Aes256>;
type Aes128CbcDecryptor = cbc::Decryptor<aes::Aes128>;
type Aes256CbcDecryptor = cbc::Decryptor<aes::Aes256>;
type Aes256EcbEncryptor = ecb::Encryptor<aes::Aes256>;
type AesBlock = aes::cipher::Block<aes::Aes128>;

pub const BLOCK_SIZE: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Algorithm {
    Aes256,
    Aes128,
}

impl Algorithm {
    pub fn label(self) -> &'static str {
        match self {
            Algorithm::Aes256 => "AES-256",
            Algorithm::Aes128 => "AES-128",
        }
    }
}

fn block(bytes: &mut [u8]) -> &mut AesBlock {
    bytes.try_into().expect("an AES block has 16 bytes")
}

/// The length of the ciphertext for a plaintext of `length` bytes: padding always adds 1 to 16 bytes.
pub fn padded_length(length: usize) -> usize {
    (length / BLOCK_SIZE + 1) * BLOCK_SIZE
}

/// AES in CBC mode with PKCS#7 padding. The result is the ciphertext alone, without the vector.
pub fn aes_cbc_encrypt(key: &[u8], iv: &[u8; BLOCK_SIZE], plaintext: &[u8]) -> Vec<u8> {
    let mut buffer = Vec::with_capacity(padded_length(plaintext.len()));
    buffer.extend_from_slice(plaintext);
    buffer.resize(padded_length(plaintext.len()), 0);
    let room = "the buffer has room for the padding";
    match key.len() {
        16 => {
            let key: &[u8; 16] = key.try_into().expect("checked length");
            Aes128CbcEncryptor::new(key.into(), iv.into()).encrypt_padded::<Pkcs7>(&mut buffer, plaintext.len()).expect(room);
        }
        32 => {
            let key: &[u8; 32] = key.try_into().expect("checked length");
            Aes256CbcEncryptor::new(key.into(), iv.into()).encrypt_padded::<Pkcs7>(&mut buffer, plaintext.len()).expect(room);
        }
        other => panic!("an AES key has 16 or 32 bytes, not {other}"),
    }
    buffer
}

/// The reverse of [`aes_cbc_encrypt`]; `None` when the key or the data is not right.
pub fn aes_cbc_decrypt(key: &[u8], iv: &[u8; BLOCK_SIZE], ciphertext: &[u8]) -> Option<Vec<u8>> {
    if ciphertext.is_empty() || ciphertext.len() % BLOCK_SIZE != 0 {
        return None;
    }
    let mut buffer = ciphertext.to_vec();
    let length = match key.len() {
        16 => {
            let key: &[u8; 16] = key.try_into().ok()?;
            Aes128CbcDecryptor::new(key.into(), iv.into()).decrypt_padded::<Pkcs7>(&mut buffer).ok()?.len()
        }
        32 => {
            let key: &[u8; 32] = key.try_into().ok()?;
            Aes256CbcDecryptor::new(key.into(), iv.into()).decrypt_padded::<Pkcs7>(&mut buffer).ok()?.len()
        }
        _ => return None,
    };
    buffer.truncate(length);
    Some(buffer)
}

/// AES-256 in CBC mode over whole blocks, without padding and with a zero vector (algorithms 8 and 9).
fn aes256_cbc_blocks(data: &mut [u8], key: &[u8; 32]) {
    let iv = [0u8; BLOCK_SIZE];
    let mut cipher = Aes256CbcEncryptor::new(key.into(), (&iv).into());
    for chunk in data.chunks_exact_mut(BLOCK_SIZE) {
        cipher.encrypt_block(block(chunk));
    }
}

/// The hash of revision 6 (algorithm 2.B): SHA-256, then rounds of AES-128 and a SHA-2 variant
/// chosen by the data, at least 64 of them.
fn hash_r6(password: &[u8], salt: &[u8], user_entry: Option<&[u8]>) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(password);
    hasher.update(salt);
    if let Some(user_entry) = user_entry {
        hasher.update(user_entry);
    }
    let mut k = hasher.finalize().to_vec();

    let mut round: u32 = 0;
    loop {
        round += 1;
        let mut k1 = Vec::with_capacity(64 * (password.len() + k.len() + user_entry.map_or(0, <[u8]>::len)));
        for _ in 0..64 {
            k1.extend_from_slice(password);
            k1.extend_from_slice(&k);
            if let Some(user_entry) = user_entry {
                k1.extend_from_slice(user_entry);
            }
        }
        let key: &[u8; 16] = k[..16].try_into().expect("K has at least 32 bytes");
        let iv: &[u8; 16] = k[16..32].try_into().expect("K has at least 32 bytes");
        let mut cipher = Aes128CbcEncryptor::new(key.into(), iv.into());
        for chunk in k1.chunks_exact_mut(BLOCK_SIZE) {
            cipher.encrypt_block(block(chunk));
        }
        let e = k1;
        k = match e[..16].iter().map(|byte| *byte as u32).sum::<u32>() % 3 {
            0 => Sha256::digest(&e).to_vec(),
            1 => Sha384::digest(&e).to_vec(),
            _ => Sha512::digest(&e).to_vec(),
        };
        if round >= 64 && (e[e.len() - 1] as u32) <= round - 32 {
            break;
        }
    }
    k[..32].try_into().expect("every SHA-2 variant gives at least 32 bytes")
}

/// A password as revision 6 wants it: normalised with SASLprep, UTF-8, at most 127 bytes.
fn password_r6(password: &str, label: &str) -> Outcome<Vec<u8>> {
    let prepared = stringprep::saslprep(password)
        .map_err(|_| EngineError::invalid(format!("The {label} password contains characters that cannot be used in a password.")))?;
    let bytes = prepared.as_bytes();
    Ok(bytes[..bytes.len().min(127)].to_vec())
}

/// A password as revision 4 wants it: one byte per character in the encoding PDF uses for text.
/// Only the characters that have the same code there as in Latin-1 are accepted.
fn password_r4(password: &str, label: &str) -> Outcome<Vec<u8>> {
    password
        .chars()
        .map(|character| match character as u32 {
            code @ (0x20..=0x7E | 0xA1..=0xAC | 0xAE..=0xFF) => Ok(code as u8),
            _ => Err(EngineError::invalid(format!(
                "The {label} password contains characters that AES-128 cannot store. Choose AES-256 instead."
            ))),
        })
        .collect()
}

/// Refuse passwords the chosen revision cannot store, before any file is touched.
pub fn check_passwords(algorithm: Algorithm, user_password: &str, owner_password: &str) -> Outcome<()> {
    match algorithm {
        Algorithm::Aes256 => {
            password_r6(user_password, "open")?;
            password_r6(owner_password, "permissions")?;
        }
        Algorithm::Aes128 => {
            password_r4(user_password, "open")?;
            password_r4(owner_password, "permissions")?;
        }
    }
    Ok(())
}

const PASSWORD_PADDING: [u8; 32] = [
    0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08, 0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68,
    0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
];

fn padded_password(password: &[u8]) -> [u8; 32] {
    let length = password.len().min(32);
    let mut padded = [0u8; 32];
    padded[..length].copy_from_slice(&password[..length]);
    padded[length..].copy_from_slice(&PASSWORD_PADDING[..32 - length]);
    padded
}

/// RC4, which revision 4 still uses to build its password entries (never for the content).
fn rc4(key: &[u8], data: &mut [u8]) {
    let mut state: [u8; 256] = std::array::from_fn(|index| index as u8);
    let mut j = 0u8;
    for i in 0..256 {
        j = j.wrapping_add(state[i]).wrapping_add(key[i % key.len()]);
        state.swap(i, j as usize);
    }
    let (mut i, mut j) = (0u8, 0u8);
    for byte in data.iter_mut() {
        i = i.wrapping_add(1);
        j = j.wrapping_add(state[i as usize]);
        state.swap(i as usize, j as usize);
        *byte ^= state[state[i as usize].wrapping_add(state[j as usize]) as usize];
    }
}

/// RC4 with the key, then 19 more times with every key byte changed by the round number.
fn rc4_twenty_rounds(key: &[u8], data: &mut [u8]) {
    rc4(key, data);
    for round in 1..=19u8 {
        let round_key: Vec<u8> = key.iter().map(|byte| byte ^ round).collect();
        rc4(&round_key, data);
    }
}

/// What is needed to encrypt the objects of one file, and the dictionary that lets a reader undo it.
pub struct SecurityHandler {
    pub algorithm: Algorithm,
    file_key: Vec<u8>,
    pub dictionary: Dictionary,
}

fn binary(bytes: &[u8]) -> Object {
    Object::String(bytes.to_vec(), StringFormat::Hexadecimal)
}

fn crypt_filter(method: &str, key_bytes: i64) -> Dictionary {
    let mut filter = Dictionary::new();
    filter.set("AuthEvent", "DocOpen");
    filter.set("CFM", method);
    filter.set("Length", key_bytes);
    let mut filters = Dictionary::new();
    filters.set("StdCF", filter);
    filters
}

impl SecurityHandler {
    /// Revision 6, AES-256. `permissions` is the value of the /P entry.
    pub fn aes256(user_password: &str, owner_password: &str, permissions: i32, env: &mut Env) -> Outcome<Self> {
        let user = password_r6(user_password, "open")?;
        let owner = password_r6(owner_password, "permissions")?;

        let file_key: [u8; 32] = env.random_bytes();

        // Algorithm 8: the user entries.
        let user_salts: [u8; 16] = env.random_bytes();
        let (validation_salt, key_salt) = user_salts.split_at(8);
        let mut user_entry = hash_r6(&user, validation_salt, None).to_vec();
        user_entry.extend_from_slice(&user_salts);
        let mut user_key = file_key;
        aes256_cbc_blocks(&mut user_key, &hash_r6(&user, key_salt, None));

        // Algorithm 9: the owner entries, which also depend on the user entry.
        let owner_salts: [u8; 16] = env.random_bytes();
        let (validation_salt, key_salt) = owner_salts.split_at(8);
        let mut owner_entry = hash_r6(&owner, validation_salt, Some(&user_entry)).to_vec();
        owner_entry.extend_from_slice(&owner_salts);
        let mut owner_key = file_key;
        aes256_cbc_blocks(&mut owner_key, &hash_r6(&owner, key_salt, Some(&user_entry)));

        // Algorithm 10: the permissions again, encrypted, so that a reader can tell they were not changed.
        let mut perms = [0u8; 16];
        perms[..4].copy_from_slice(&(permissions as u32).to_le_bytes());
        perms[4..8].copy_from_slice(&[0xFF; 4]);
        perms[8] = b'T'; // the metadata is encrypted as well
        perms[9..12].copy_from_slice(b"adb");
        let filler: [u8; 4] = env.random_bytes();
        perms[12..].copy_from_slice(&filler);
        Aes256EcbEncryptor::new((&file_key).into()).encrypt_block(block(&mut perms));

        let mut dictionary = Dictionary::new();
        dictionary.set("Filter", "Standard");
        dictionary.set("V", 5);
        dictionary.set("R", 6);
        dictionary.set("Length", 256);
        dictionary.set("CF", crypt_filter("AESV3", 32));
        dictionary.set("StmF", "StdCF");
        dictionary.set("StrF", "StdCF");
        dictionary.set("O", binary(&owner_entry));
        dictionary.set("U", binary(&user_entry));
        dictionary.set("OE", binary(&owner_key));
        dictionary.set("UE", binary(&user_key));
        dictionary.set("P", permissions as i64);
        dictionary.set("Perms", binary(&perms));
        dictionary.set("EncryptMetadata", true);
        Ok(Self { algorithm: Algorithm::Aes256, file_key: file_key.to_vec(), dictionary })
    }

    /// Revision 4, AES-128. The key depends on the first part of the file identifier.
    pub fn aes128(user_password: &str, owner_password: &str, permissions: i32, file_id: &[u8]) -> Outcome<Self> {
        let user = password_r4(user_password, "open")?;
        let owner = password_r4(owner_password, "permissions")?;

        // Algorithm 3: the owner entry.
        let mut digest = Md5::digest(padded_password(&owner));
        for _ in 0..50 {
            digest = Md5::digest(digest);
        }
        let mut owner_entry = padded_password(&user);
        rc4_twenty_rounds(&digest[..16], &mut owner_entry);

        // Algorithm 2: the key of the file.
        let mut hasher = Md5::new();
        hasher.update(padded_password(&user));
        hasher.update(owner_entry);
        hasher.update((permissions as u32).to_le_bytes());
        hasher.update(file_id);
        let mut digest = hasher.finalize();
        for _ in 0..50 {
            digest = Md5::digest(&digest[..16]);
        }
        let file_key = digest[..16].to_vec();

        // Algorithm 5: the user entry; its second half may hold anything.
        let mut hasher = Md5::new();
        hasher.update(PASSWORD_PADDING);
        hasher.update(file_id);
        let mut user_entry = [0u8; 32];
        user_entry[..16].copy_from_slice(&hasher.finalize());
        rc4_twenty_rounds(&file_key, &mut user_entry[..16]);

        let mut dictionary = Dictionary::new();
        dictionary.set("Filter", "Standard");
        dictionary.set("V", 4);
        dictionary.set("R", 4);
        dictionary.set("Length", 128);
        dictionary.set("CF", crypt_filter("AESV2", 16));
        dictionary.set("StmF", "StdCF");
        dictionary.set("StrF", "StdCF");
        dictionary.set("O", binary(&owner_entry));
        dictionary.set("U", binary(&user_entry));
        dictionary.set("P", permissions as i64);
        dictionary.set("EncryptMetadata", true);
        Ok(Self { algorithm: Algorithm::Aes128, file_key, dictionary })
    }

    /// The key for the strings and the stream of one object (algorithm 1 for AES-128; with AES-256
    /// every object uses the key of the file).
    pub fn object_key(&self, id: ObjectId) -> Vec<u8> {
        match self.algorithm {
            Algorithm::Aes256 => self.file_key.clone(),
            Algorithm::Aes128 => {
                let mut hasher = Md5::new();
                hasher.update(&self.file_key);
                hasher.update(&id.0.to_le_bytes()[..3]);
                hasher.update(&id.1.to_le_bytes()[..2]);
                hasher.update(b"sAlT");
                hasher.finalize()[..16].to_vec()
            }
        }
    }
}

/// A stream left for the caller to encrypt.
pub struct BulkItem {
    pub object: ObjectId,
    pub key: Vec<u8>,
    pub iv: [u8; BLOCK_SIZE],
    pub done: bool,
}

fn encrypt_string(bytes: &mut Vec<u8>, key: &[u8], env: &mut Env) {
    let iv: [u8; BLOCK_SIZE] = env.random_bytes();
    let mut encrypted = iv.to_vec();
    encrypted.extend_from_slice(&aes_cbc_encrypt(key, &iv, bytes));
    *bytes = encrypted;
}

/// A signature keeps its /Contents readable: it holds the signature itself.
fn is_signature(dictionary: &Dictionary) -> bool {
    dictionary.has_type(b"Sig") || dictionary.has_type(b"DocTimeStamp") || (dictionary.has(b"ByteRange") && dictionary.has(b"Contents"))
}

fn encrypt_dictionary(dictionary: &mut Dictionary, key: &[u8], env: &mut Env) {
    let signature = is_signature(dictionary);
    for (name, value) in dictionary.iter_mut() {
        if signature && name == b"Contents" {
            continue;
        }
        encrypt_value(value, key, env);
    }
}

fn encrypt_value(value: &mut Object, key: &[u8], env: &mut Env) {
    match value {
        Object::String(bytes, _) => encrypt_string(bytes, key, env),
        Object::Array(items) => {
            for item in items.iter_mut() {
                encrypt_value(item, key, env);
            }
        }
        Object::Dictionary(dictionary) => encrypt_dictionary(dictionary, key, env),
        _ => {}
    }
}

/// True when a stream says that its content is not to be encrypted with the file's filter.
fn opts_out(stream: &lopdf::Stream) -> bool {
    stream.filters().map(|filters| filters.contains(&&b"Crypt"[..])).unwrap_or(false)
}

/// Encrypt every string and stream of the document in place.
///
/// A stream of `bulk_threshold` bytes or more is not encrypted here. Its key and vector are
/// returned, and its content stays as it is until [`store_bulk`] or [`encrypt_bulk_locally`] is
/// called for it. With `None` everything is encrypted here.
pub fn encrypt_objects(document: &mut Document, handler: &SecurityHandler, env: &mut Env, bulk_threshold: Option<usize>) -> Vec<BulkItem> {
    let mut bulk = Vec::new();
    for (&id, object) in document.objects.iter_mut() {
        let key = handler.object_key(id);
        match object {
            Object::Stream(stream) => {
                // A cross-reference stream is never encrypted, nor are the strings in its dictionary.
                if stream.dict.has_type(b"XRef") {
                    continue;
                }
                let keeps_content = opts_out(stream);
                encrypt_dictionary(&mut stream.dict, &key, env);
                if keeps_content {
                    continue;
                }
                let iv: [u8; BLOCK_SIZE] = env.random_bytes();
                if bulk_threshold.is_some_and(|threshold| stream.content.len() >= threshold) {
                    bulk.push(BulkItem { object: id, key, iv, done: false });
                } else {
                    let mut encrypted = iv.to_vec();
                    encrypted.extend_from_slice(&aes_cbc_encrypt(&key, &iv, &stream.content));
                    stream.set_content(encrypted);
                }
            }
            other => encrypt_value(other, &key, env),
        }
    }
    bulk
}

/// The content of a stream that was left for the caller.
pub fn bulk_plaintext<'a>(document: &'a Document, item: &BulkItem) -> &'a [u8] {
    match document.objects.get(&item.object) {
        Some(Object::Stream(stream)) if !item.done => &stream.content,
        _ => &[],
    }
}

/// Put the ciphertext the caller produced in place of the content.
pub fn store_bulk(document: &mut Document, item: &mut BulkItem, ciphertext: &[u8]) -> Outcome<()> {
    let Some(Object::Stream(stream)) = document.objects.get_mut(&item.object) else {
        return Err(EngineError::internal("a stream to be encrypted has disappeared"));
    };
    if item.done {
        return Err(EngineError::internal("a stream was encrypted twice"));
    }
    if ciphertext.len() != padded_length(stream.content.len()) {
        return Err(EngineError::internal("the encrypted stream has the wrong length"));
    }
    let mut encrypted = Vec::with_capacity(BLOCK_SIZE + ciphertext.len());
    encrypted.extend_from_slice(&item.iv);
    encrypted.extend_from_slice(ciphertext);
    stream.set_content(encrypted);
    item.done = true;
    Ok(())
}

/// Encrypt a stream that was left for the caller with the implementation in this module.
pub fn encrypt_bulk_locally(document: &mut Document, item: &mut BulkItem) -> Outcome<()> {
    let ciphertext = aes_cbc_encrypt(&item.key, &item.iv, bulk_plaintext(document, item));
    store_bulk(document, item, &ciphertext)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[test]
    fn aes_cbc_matches_the_published_vector() {
        // NIST SP 800-38A, F.2.1 (CBC-AES128.Encrypt), first block.
        let key = [0x2b, 0x7e, 0x15, 0x16, 0x28, 0xae, 0xd2, 0xa6, 0xab, 0xf7, 0x15, 0x88, 0x09, 0xcf, 0x4f, 0x3c];
        let iv: [u8; 16] = std::array::from_fn(|index| index as u8);
        let plaintext = [0x6b, 0xc1, 0xbe, 0xe2, 0x2e, 0x40, 0x9f, 0x96, 0xe9, 0x3d, 0x7e, 0x11, 0x73, 0x93, 0x17, 0x2a];
        let ciphertext = aes_cbc_encrypt(&key, &iv, &plaintext);
        assert_eq!(hex(&ciphertext[..16]), "7649abac8119b246cee98e9b12e9197d");
        assert_eq!(ciphertext.len(), 32, "a full block of padding follows a full block of data");
        assert_eq!(aes_cbc_decrypt(&key, &iv, &ciphertext).unwrap(), plaintext);
    }

    #[test]
    fn aes256_round_trips_for_every_length() {
        let key = [7u8; 32];
        let iv = [9u8; 16];
        for length in [0usize, 1, 15, 16, 17, 31, 32, 33, 1000] {
            let plaintext: Vec<u8> = (0..length).map(|index| (index * 31) as u8).collect();
            let ciphertext = aes_cbc_encrypt(&key, &iv, &plaintext);
            assert_eq!(ciphertext.len(), padded_length(length));
            assert_eq!(aes_cbc_decrypt(&key, &iv, &ciphertext).unwrap(), plaintext);
        }
        assert!(aes_cbc_decrypt(&[1u8; 32], &iv, &aes_cbc_encrypt(&key, &iv, b"secret")).map_or(true, |plain| plain != b"secret"));
    }

    #[test]
    fn rc4_matches_the_published_vector() {
        // RFC 6229 is long; this is the classic "Key" / "Plaintext" pair.
        let mut data = *b"Plaintext";
        rc4(b"Key", &mut data);
        assert_eq!(hex(&data), "bbf316e8d940af0ad3");
    }

    #[test]
    fn passwords_are_prepared_as_each_revision_asks() {
        assert_eq!(password_r4("abc é", "open").unwrap(), vec![b'a', b'b', b'c', b' ', 0xE9]);
        assert_eq!(password_r4("price €5", "open").unwrap_err().code, "INVALID_OPTIONS");
        assert_eq!(password_r6("ａｂｃ", "open").unwrap(), b"abc", "full-width letters are normalised");
        assert_eq!(password_r6(&"x".repeat(200), "open").unwrap().len(), 127);
    }
}
