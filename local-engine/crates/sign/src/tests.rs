//! Tests with the sample certificates and the sample files that another program has signed
//! (tests/engine/reference/files, written by scripts/make-signing-samples.py).

use paperloom_core::lopdf::{Document, Object};
use paperloom_core::pdf::load;
use paperloom_core::{Env, InputFile, JobResult, Outcome, Picture, Session, Value};
use rsa::sha2::{Digest, Sha256};

use crate::der::{self, Reader};
use crate::keys::PrivateKey;
use crate::pkcs12::{self, Identity, Refusal};
use crate::x509::PublicKey;
use crate::{cms, create, field};

const NOW: &str = "D:20261206205053+05'30'";

fn sample(name: &str) -> Vec<u8> {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/engine/reference/files/");
    std::fs::read(format!("{folder}{name}")).unwrap_or_else(|_| panic!("the sample {name} is missing"))
}

/// The samples that hold a usable key, with their passwords, and what is to be found in them:
/// the kind of key, the name the certificate certifies, and how many other certificates there are.
const SIGNERS: [(&str, &str, &str, &str, usize); 13] = [
    ("signer.p12", "p12-PASSWORD-7f3a", "RSA", "Paperloom Test Signer", 0),
    ("signer-3des.p12", "old pässword €", "RSA", "Paperloom Test Signer", 0),
    ("signer-rc2.p12", "rc2-pass", "RSA", "Paperloom Test Signer", 0),
    ("signer-rc2-128.p12", "rc2-pass", "RSA", "Paperloom Test Signer", 0),
    ("signer-aes-128.p12", "aes-pass", "RSA", "Paperloom Test Signer", 0),
    ("signer-pbmac1.p12", "pbmac1-pass", "RSA", "Paperloom Test Signer", 0),
    ("signer-empty-password.p12", "", "RSA", "Paperloom Test Signer", 0),
    ("signer-unprotected.p12", "", "RSA", "Paperloom Test Signer", 0),
    ("signer-ber.p12", "p12-PASSWORD-7f3a", "RSA", "Paperloom Test Signer", 0),
    ("signer-chain.p12", "chain-pass", "RSA", "Paperloom Chain Signer", 2),
    ("signer-p256.p12", "p256-pass", "P-256", "Paperloom P-256 Signer", 0),
    ("signer-p384.p12", "p384-pass", "P-384", "Paperloom P-384 Signer", 0),
    ("signer-expired.p12", "expired-pass", "RSA", "Paperloom Expired Signer", 0),
];

fn kind(key: &PrivateKey) -> &'static str {
    match key {
        PrivateKey::Rsa(_) => "RSA",
        PrivateKey::P256(_) => "P-256",
        PrivateKey::P384(_) => "P-384",
    }
}

fn refusal(name: &str, password: &str) -> Refusal {
    match pkcs12::open(&sample(name), password) {
        Ok(_) => panic!("{name} opened"),
        Err(refusal) => refusal,
    }
}

#[test]
fn every_kind_of_file_gives_its_key_and_its_certificates() {
    for (file, password, key, subject, others) in SIGNERS {
        let identity = pkcs12::open(&sample(file), password).unwrap_or_else(|refusal| panic!("{file}: {refusal:?}"));
        assert_eq!(kind(&identity.key), key, "{file}");
        assert_eq!(identity.certificate.subject_shown(), format!("Common Name: {subject}, Organization: Paperloom QA, Country: NO"), "{file}");
        assert_eq!(identity.others.len(), others, "{file}");
        assert!(identity.key.belongs_to(&identity.certificate.key), "{file}");
    }
    let chain = pkcs12::open(&sample("signer-chain.p12"), "chain-pass").unwrap();
    assert_eq!(chain.others.iter().map(|other| other.subject_shown()).collect::<Vec<_>>(), [
        "Common Name: Paperloom Test Intermediate, Organization: Paperloom QA, Country: NO",
        "Common Name: Paperloom Test Root, Organization: Paperloom QA, Country: NO",
    ]);
    assert!(matches!(&chain.others[0].key, PublicKey::Curve { curve, .. } if curve == crate::keys::P256));
    assert_eq!(chain.certificate.issuer, chain.others[0].subject, "the signer's certificate names its issuer");
    assert_eq!(chain.certificate.serial, [0x5A, 0x17, 0xE5, 0x12]);
    assert_eq!(chain.certificate.not_before.iso(), "2026-01-01T00:00:00+00:00");
    assert_eq!(chain.certificate.not_after.iso(), "2046-01-01T00:00:00+00:00");
    let late = pkcs12::open(&sample("signer-future.p12"), "future-pass").unwrap();
    assert_eq!(late.certificate.not_before.iso(), "2090-01-01T00:00:00+00:00", "a year that takes four digits");
}

#[test]
fn a_wrong_password_and_what_is_no_such_file_are_told_apart() {
    for (file, password, ..) in SIGNERS {
        let wrong = format!("{password}x");
        assert_eq!(refusal(file, &wrong), Refusal::WrongPassword, "{file}");
        if !password.is_empty() {
            assert_eq!(refusal(file, ""), Refusal::WrongPassword, "{file} without a password");
        }
    }
    assert_eq!(refusal("signer-3des.p12", "old password"), Refusal::WrongPassword);
    assert_eq!(refusal("signer-3des.p12", "old pässword"), Refusal::WrongPassword);
    assert_eq!(refusal("report.pdf", "p12-PASSWORD-7f3a"), Refusal::NotPkcs12);
    assert_eq!(refusal("logo.png", ""), Refusal::NotPkcs12);
    assert_eq!(refusal("notes.txt", ""), Refusal::NotPkcs12);
    assert_eq!(pkcs12::open(&[], "").err(), Some(Refusal::NotPkcs12));
    assert_eq!(refusal("certificate-without-key.p12", "p12-PASSWORD-7f3a"), Refusal::NoKey);
    assert_eq!(refusal("signer-ed25519.p12", "ed-pass"), Refusal::Key("an Ed25519 key".to_string()));
    assert_eq!(refusal("signer-p521.p12", "p521-pass"), Refusal::Key("an elliptic-curve key on P-521".to_string()));
    // A file that is cut short anywhere, or changed anywhere, is never taken for a good one.
    let whole = sample("signer.p12");
    for cut in [1, 10, whole.len() / 2, whole.len() - 1] {
        assert!(pkcs12::open(&whole[..cut], "p12-PASSWORD-7f3a").is_err(), "cut at {cut}");
    }
    for position in (40..whole.len()).step_by(97) {
        let mut changed = whole.clone();
        changed[position] ^= 0x20;
        assert!(pkcs12::open(&changed, "p12-PASSWORD-7f3a").is_err(), "changed at {position}");
    }
}

/// The digest a key signed, checked with the public half of the same key.
fn verifies(identity: &Identity, digest: &[u8; 32], signature: &[u8]) -> bool {
    use p256::ecdsa::signature::hazmat::PrehashVerifier;
    match &identity.key {
        PrivateKey::Rsa(key) => key.to_public_key().verify(rsa::Pkcs1v15Sign::new::<Sha256>(), digest, signature).is_ok(),
        PrivateKey::P256(key) => p256::ecdsa::Signature::from_der(signature).is_ok_and(|signature| key.verifying_key().verify_prehash(digest, &signature).is_ok()),
        PrivateKey::P384(key) => p384::ecdsa::Signature::from_der(signature).is_ok_and(|signature| key.verifying_key().verify_prehash(digest, &signature).is_ok()),
    }
}

/// What a signed message says: the digest of the document it names, the bytes its signature
/// was made over, the signature, and how many certificates it brings.
struct Message {
    document_digest: Vec<u8>,
    signed: Vec<u8>,
    signature: Vec<u8>,
    certificates: usize,
    kinds: Vec<String>,
}

fn read_message(message: &[u8]) -> Message {
    let mut outer = Reader::new(message).sequence().unwrap();
    assert_eq!(outer.oid().unwrap(), "1.2.840.113549.1.7.2");
    let mut data = outer.explicit(0).unwrap().sequence().unwrap();
    assert_eq!(data.small_number().unwrap(), 1);
    data.set().unwrap();
    let mut content = data.sequence().unwrap();
    assert_eq!(content.oid().unwrap(), "1.2.840.113549.1.7.1");
    assert!(content.done(), "the message does not carry what it signs");
    let mut certificates = Reader::new(data.expect(der::context(0)).unwrap().content);
    let mut count = 0;
    while !certificates.done() {
        certificates.expect(der::SEQUENCE).unwrap();
        count += 1;
    }
    let mut signer = data.set().unwrap().sequence().unwrap();
    assert_eq!(signer.small_number().unwrap(), 1);
    signer.sequence().unwrap();
    signer.sequence().unwrap();
    let statements = signer.expect(der::context(0)).unwrap();
    signer.sequence().unwrap();
    let signature = signer.octets().unwrap().into_owned();
    let mut signed = statements.whole.to_vec();
    signed[0] = der::SET;
    let mut kinds = Vec::new();
    let mut document_digest = Vec::new();
    let mut previous: Option<&[u8]> = None;
    let mut members = Reader::new(statements.content);
    while !members.done() {
        let member = members.expect(der::SEQUENCE).unwrap();
        assert!(previous.is_none_or(|previous| previous < member.whole), "the statements stand in the order DER asks for");
        previous = Some(member.whole);
        let mut parts = Reader::new(member.content);
        let kind = parts.oid().unwrap();
        if kind == "1.2.840.113549.1.9.4" {
            document_digest = parts.set().unwrap().octets().unwrap().into_owned();
        }
        kinds.push(kind);
    }
    Message { document_digest, signed, signature, certificates: count, kinds }
}

#[test]
fn every_key_signs_and_its_signature_holds() {
    let digest: [u8; 32] = Sha256::digest(b"what is signed").into();
    let at = crate::x509::Moment::of_pdf_date(NOW);
    for (file, password, ..) in SIGNERS {
        let identity = pkcs12::open(&sample(file), password).unwrap();
        let mut env = Env::seeded("signing");
        let message = cms::sign(&identity, &digest, at.as_ref(), &mut *env.random).unwrap();
        assert!(message.len() <= cms::longest(&identity, at.as_ref()), "{file}: the room that is kept is enough");
        assert!(cms::longest(&identity, at.as_ref()) - message.len() <= 8, "{file}: and not much more than enough");
        let read = read_message(&message);
        assert_eq!(read.document_digest, digest, "{file}");
        assert_eq!(read.certificates, 1 + identity.others.len(), "{file}");
        assert_eq!(read.kinds.len(), 5, "{file}");
        let signed: [u8; 32] = Sha256::digest(&read.signed).into();
        assert!(verifies(&identity, &signed, &read.signature), "{file}: the signature is one of this key over the statements");
        // The same key signs the same statements the same way, whatever the random bytes were.
        let again = cms::sign(&identity, &digest, at.as_ref(), &mut *Env::seeded("other").random).unwrap();
        assert_eq!(message, again, "{file}");
        // Without a time there is one statement less.
        let timeless = read_message(&cms::sign(&identity, &digest, None, &mut *env.random).unwrap());
        assert_eq!(timeless.kinds.len(), 4, "{file}");
        // Another document, another signature.
        let other: [u8; 32] = Sha256::digest(b"what is not signed").into();
        assert!(!verifies(&identity, &other, &read.signature), "{file}");
    }
}

// --------------------------------------------------------------------------- whole jobs

fn options(entries: Vec<(&str, Value)>) -> Vec<(String, Value)> {
    entries.into_iter().map(|(key, value)| (key.to_string(), value)).collect()
}

fn text_element() -> Value {
    Value::Map(options(vec![
        ("type", Value::from("text")),
        ("page", Value::Int(1)),
        ("x", Value::Float(0.1)),
        ("y", Value::Float(0.8)),
        ("text", Value::from("Signed by Dana Whitfield")),
        ("fontSize", Value::Int(10)),
    ]))
}

struct Job<'a> {
    file: &'a str,
    password: Option<&'a str>,
    certificate: Option<(&'a str, &'a str)>,
    options: Vec<(&'a str, Value)>,
    seed: &'a str,
}

impl Default for Job<'_> {
    fn default() -> Self {
        Self { file: "report.pdf", password: None, certificate: Some(("signer.p12", "p12-PASSWORD-7f3a")), options: Vec::new(), seed: "sign" }
    }
}

fn run(job: Job) -> Outcome<(JobResult, Vec<Vec<u8>>)> {
    let mut given = options(job.options);
    given.push(("now".to_string(), Value::from(NOW)));
    if let Some((_, password)) = job.certificate {
        given.push(("certificatePassword".to_string(), Value::from(password)));
    }
    let mut session = Session::with_tools("sign-pdf", &given, 1, Env::seeded(job.seed), create)?;
    if let Some((file, _)) = job.certificate {
        session.asset(crate::CERTIFICATE, file, Picture::Jpeg(sample(file)))?;
    }
    let mut files = Vec::new();
    session.add(InputFile { name: job.file.to_string(), bytes: sample(job.file), password: job.password.map(str::to_string) })?;
    while session.next()? {
        let mut file = Vec::new();
        session.write(&mut file)?;
        files.push(file);
    }
    session.complete();
    while session.next()? {
        let mut file = Vec::new();
        session.write(&mut file)?;
        files.push(file);
    }
    Ok((session.finish()?, files))
}

fn stat<'a>(result: &'a JobResult, key: &str) -> &'a Value {
    &result.stats.iter().find(|(name, _)| name == key).unwrap_or_else(|| panic!("no {key} in the statistics")).1
}

fn entry<'a>(value: &'a Value, key: &str) -> &'a Value {
    match value {
        Value::Map(entries) => &entries.iter().find(|(name, _)| name == key).unwrap_or_else(|| panic!("no {key}")).1,
        other => panic!("{other:?} has no entries"),
    }
}

/// The signatures of a file, each as: the name of its field, the four numbers of its range, and its message.
fn signatures(document: &Document) -> Vec<(String, Vec<i64>, Vec<u8>)> {
    let catalog = document.catalog().unwrap();
    let form = document.dereference(catalog.get(b"AcroForm").unwrap()).unwrap().1.as_dict().unwrap();
    let fields = document.dereference(form.get(b"Fields").unwrap()).unwrap().1.as_array().unwrap();
    fields
        .iter()
        .filter_map(|field| {
            let field = document.dereference(field).ok()?.1.as_dict().ok()?;
            let value = document.dereference(field.get(b"V").ok()?).ok()?.1.as_dict().ok()?;
            let range = value.get(b"ByteRange").ok()?.as_array().ok()?.iter().map(|number| number.as_i64().unwrap()).collect();
            let name = String::from_utf8_lossy(field.get(b"T").ok()?.as_str().ok()?).into_owned();
            Some((name, range, value.get(b"Contents").ok()?.as_str().ok()?.to_vec()))
        })
        .collect()
}

/// Check a signature of a file the way a reader does: its range covers the file but for the
/// room of the signature, the digest of those bytes is the one the message names, and the
/// signature over the statements is one of the signer's key.
fn holds(file: &[u8], range: &[i64], message: &[u8], identity: &Identity) -> bool {
    let (first, room_end, rest) = (range[1] as usize, range[2] as usize, range[3] as usize);
    assert_eq!(range[0], 0);
    assert_eq!(file[first], b'<');
    assert_eq!(file[room_end - 1], b'>');
    let covered: [u8; 32] = {
        let mut hasher = Sha256::new();
        hasher.update(&file[..first]);
        hasher.update(&file[room_end..room_end + rest]);
        hasher.finalize().into()
    };
    let read = read_message(message);
    let signed: [u8; 32] = Sha256::digest(&read.signed).into();
    read.document_digest == covered && verifies(identity, &signed, &read.signature)
}

fn signer() -> Identity {
    pkcs12::open(&sample("signer.p12"), "p12-PASSWORD-7f3a").unwrap()
}

#[test]
fn a_certificate_alone_adds_the_signature_to_the_file_as_it_came() {
    let original = sample("report.pdf");
    let (result, files) = run(Job { options: vec![("reason", Value::from("Approval")), ("location", Value::from("Oslo")), ("signerName", Value::from("Dana Whitfield"))], ..Job::default() }).unwrap();
    assert_eq!(files.len(), 1);
    let file = &files[0];
    assert_eq!(result.outputs[0].name, "report-signed.pdf");
    assert_eq!(result.outputs[0].mime, "application/pdf");
    assert_eq!(result.outputs[0].size, file.len());
    assert!(file.starts_with(&original), "what was there stays, byte for byte");
    let document = load(file, None, false).unwrap();
    assert_eq!(document.get_pages().len(), 3);
    let found = signatures(&document);
    assert_eq!(found.len(), 1);
    let (name, range, message) = &found[0];
    assert_eq!(name, "Signature1");
    assert_eq!((range[2] + range[3]) as usize, file.len(), "the signature covers the file to its end");
    assert!(range[1] as usize > original.len(), "and all of what was there");
    assert!(holds(file, range, message, &signer()));
    // One byte changed anywhere outside the signature, and it does not hold any more.
    for position in [10, original.len() / 2, original.len() + 5, file.len() - 3] {
        let mut changed = file.clone();
        changed[position] ^= 1;
        assert!(!holds(&changed, range, message, &signer()), "changed at {position}");
    }
    let signature = stat(&result, "digitalSignature");
    assert_eq!(entry(signature, "subject"), &Value::from("Common Name: Paperloom Test Signer, Organization: Paperloom QA, Country: NO"));
    assert_eq!(entry(signature, "field"), &Value::from("Signature1"));
    assert_eq!(entry(signature, "locked"), &Value::Bool(false));
    assert_eq!(entry(signature, "certificateExpires"), &Value::from("2046-01-01T00:00:00+00:00"));
    assert_eq!(stat(&result, "pages"), &Value::Int(3));
    assert_eq!(stat(&result, "elements"), &Value::Map(Vec::new()));
    assert_eq!(result.notes, ["The document carries a cryptographic signature. Any later change to the file will invalidate it."]);
    // What the signature says of itself.
    let value = {
        let form = document.catalog().unwrap().get(b"AcroForm").unwrap();
        let form = document.dereference(form).unwrap().1.as_dict().unwrap();
        assert_eq!(form.get(b"SigFlags").unwrap().as_i64().unwrap(), 3);
        let field = document.dereference(&form.get(b"Fields").unwrap().as_array().unwrap()[0]).unwrap().1.as_dict().unwrap();
        document.dereference(field.get(b"V").unwrap()).unwrap().1.as_dict().unwrap().clone()
    };
    assert_eq!(value.get(b"Reason").unwrap().as_str().unwrap(), b"Approval");
    assert_eq!(value.get(b"Location").unwrap().as_str().unwrap(), b"Oslo");
    assert_eq!(value.get(b"Name").unwrap().as_str().unwrap(), b"Dana Whitfield");
    assert_eq!(value.get(b"M").unwrap().as_str().unwrap(), NOW.as_bytes());
    assert_eq!(value.get(b"SubFilter").unwrap().as_name().unwrap(), b"adbe.pkcs7.detached");
    assert!(!value.has(b"Reference"));
    // The same job gives the same file.
    let (_, again) = run(Job { options: vec![("reason", Value::from("Approval")), ("location", Value::from("Oslo")), ("signerName", Value::from("Dana Whitfield"))], ..Job::default() }).unwrap();
    assert_eq!(&again[0], file);
}

#[test]
fn a_mark_and_a_certificate_sign_the_file_that_carries_the_mark() {
    let (result, files) = run(Job { options: vec![("elements", Value::List(vec![text_element()])), ("lockDocument", Value::Bool(true))], ..Job::default() }).unwrap();
    let file = &files[0];
    assert!(!file.starts_with(&sample("report.pdf")[..600]), "the file was written anew");
    let document = load(file, None, false).unwrap();
    let found = signatures(&document);
    assert_eq!(found.len(), 1);
    assert_eq!((found[0].1[2] + found[0].1[3]) as usize, file.len());
    assert!(holds(file, &found[0].1, &found[0].2, &signer()));
    assert_eq!(entry(stat(&result, "digitalSignature"), "locked"), &Value::Bool(true));
    assert_eq!(stat(&result, "elements"), &Value::Map(vec![("text".to_string(), Value::Int(1))]));
    // The document is certified: its catalog names the signature as the one that allows nothing after it.
    let catalog = document.catalog().unwrap();
    let permissions = document.dereference(catalog.get(b"Perms").unwrap()).unwrap().1.as_dict().unwrap();
    let certification = document.dereference(permissions.get(b"DocMDP").unwrap()).unwrap().1.as_dict().unwrap();
    assert!(certification.has(b"ByteRange"));
    assert_eq!(field::survey(&document).certified, Some(1));
    assert_eq!(field::survey(&document).signed, 1);
}

#[test]
fn a_mark_alone_is_the_work_of_the_editor() {
    let (result, files) = run(Job { certificate: None, options: vec![("elements", Value::List(vec![text_element()]))], ..Job::default() }).unwrap();
    assert_eq!(result.outputs[0].name, "report-signed.pdf");
    assert_eq!(stat(&result, "digitalSignature"), &Value::Null);
    assert_eq!(result.notes, [crate::ONLY_A_MARK]);
    // The file is the one Add signatures writes.
    let given = options(vec![("elements", Value::List(vec![text_element()])), ("now", Value::from(NOW))]);
    let mut session = Session::with_tools("add-signatures", &given, 1, Env::seeded("sign"), create).unwrap();
    session.add(InputFile { name: "report.pdf".to_string(), bytes: sample("report.pdf"), password: None }).unwrap();
    assert!(session.next().unwrap());
    let mut expected = Vec::new();
    session.write(&mut expected).unwrap();
    assert_eq!(files[0], expected);
    assert!(field::survey(&load(&files[0], None, false).unwrap()).signed == 0);
    // Nothing to place and no certificate: nothing to do.
    let nothing = run(Job { certificate: None, ..Job::default() }).err().unwrap();
    assert_eq!((nothing.code, nothing.message.as_str()), ("NOTHING_TO_DO", "Place your signature on a page, or add a digital certificate, before signing."));
    // A signed file that is only given a mark is written anew, and the visitor is told what that means.
    let (result, _) = run(Job { file: "signed-by-another.pdf", certificate: None, options: vec![("elements", Value::List(vec![text_element()]))], ..Job::default() }).unwrap();
    assert_eq!(result.notes, [crate::ONLY_A_MARK.to_string(), crate::earlier_signature_note("signed-by-another.pdf")]);
}

#[test]
fn a_second_signature_stands_beside_the_first() {
    let other = pkcs12::open(&sample("signer-p256.p12"), "p256-pass").unwrap();
    for file in ["signed-by-another.pdf", "signed-with-object-streams.pdf", "certified-form-filling.pdf"] {
        let original = sample(file);
        let (result, files) = run(Job { file, ..Job::default() }).unwrap_or_else(|error| panic!("{file}: {error}"));
        let signed = &files[0];
        assert!(signed.starts_with(&original), "{file}");
        let document = load(signed, None, false).unwrap();
        let found = signatures(&document);
        assert_eq!(found.iter().map(|(name, ..)| name.as_str()).collect::<Vec<_>>(), ["Signature1", "Signature2"], "{file}");
        // The first signature holds as before - over the part of the file it was made for.
        assert!(holds(signed, &found[0].1, &found[0].2, &other), "{file}: the earlier signature");
        assert_eq!((found[0].1[2] + found[0].1[3]) as usize, original.len(), "{file}");
        assert!(holds(signed, &found[1].1, &found[1].2, &signer()), "{file}: the new signature");
        assert_eq!((found[1].1[2] + found[1].1[3]) as usize, signed.len(), "{file}");
        assert_eq!(entry(stat(&result, "digitalSignature"), "field"), &Value::from("Signature2"));
        assert!(result.notes.iter().any(|note| note.starts_with("The file already carried 1 digital signature. Yours was added after it")), "{file}: {:?}", result.notes);
    }
}

#[test]
fn what_would_break_an_earlier_signature_is_refused() {
    let certified = run(Job { file: "certified-no-changes.pdf", ..Job::default() }).err().unwrap();
    assert_eq!(certified.code, "UNSUPPORTED_FILE");
    assert!(certified.message.contains("was certified by its signer"), "{}", certified.message);
    let second = run(Job { file: "signed-by-another.pdf", options: vec![("lockDocument", Value::Bool(true))], ..Job::default() }).err().unwrap();
    assert_eq!(second.code, "INVALID_OPTIONS");
    assert!(second.message.contains("can only be certified by its first signature"), "{}", second.message);
    let marked = run(Job { file: "signed-by-another.pdf", options: vec![("elements", Value::List(vec![text_element()]))], ..Job::default() }).err().unwrap();
    assert_eq!(marked.code, "INVALID_OPTIONS");
    assert!(marked.message.contains("is signed digitally already"), "{}", marked.message);
}

#[test]
fn a_protected_file_stays_protected_and_is_signed() {
    let original = sample("locked.pdf");
    let (result, files) = run(Job { file: "locked.pdf", password: Some("s3cret!"), options: vec![("reason", Value::from("Approval ✓"))], ..Job::default() }).unwrap();
    let file = &files[0];
    assert!(file.starts_with(&original));
    assert!(load(file, None, false).is_err(), "it does not open without its password");
    let document = load(file, Some("s3cret!"), false).unwrap();
    let found = signatures(&document);
    assert_eq!(found.len(), 1);
    assert!(holds(file, &found[0].1, &found[0].2, &signer()));
    assert!(result.notes.iter().any(|note| note == "The result is protected with the same password as the original file."), "{:?}", result.notes);
    // What the signature says of itself was encrypted like the rest, and reads again with the password.
    let value = {
        let form = document.dereference(document.catalog().unwrap().get(b"AcroForm").unwrap()).unwrap().1.as_dict().unwrap();
        let field = document.dereference(&document.dereference(form.get(b"Fields").unwrap()).unwrap().1.as_array().unwrap()[0]).unwrap().1.as_dict().unwrap();
        document.dereference(field.get(b"V").unwrap()).unwrap().1.as_dict().unwrap().clone()
    };
    assert_eq!(paperloom_core::lopdf::decode_text_string(value.get(b"Reason").unwrap()).unwrap(), "Approval ✓");
    assert!(!file[original.len()..].windows(8).any(|window| window == b"Approval"), "the reason does not stand in the file in the clear");
    // The same job gives the same file here as well: the vectors come from the seed.
    let (_, again) = run(Job { file: "locked.pdf", password: Some("s3cret!"), options: vec![("reason", Value::from("Approval ✓"))], ..Job::default() }).unwrap();
    assert_eq!(&again[0], file);
    // Without the password, or with a wrong one, nothing is signed.
    assert_eq!(run(Job { file: "locked.pdf", ..Job::default() }).err().unwrap().code, "PASSWORD_REQUIRED");
    assert_eq!(run(Job { file: "locked.pdf", password: Some("nope"), ..Job::default() }).err().unwrap().code, "WRONG_PASSWORD");
    // A protected file that gets a mark as well is written anew, protected, and signed.
    let (_, files) = run(Job { file: "locked.pdf", password: Some("s3cret!"), options: vec![("elements", Value::List(vec![text_element()]))], ..Job::default() }).unwrap();
    assert!(load(&files[0], None, false).is_err());
    let document = load(&files[0], Some("s3cret!"), false).unwrap();
    let found = signatures(&document);
    assert!(holds(&files[0], &found[0].1, &found[0].2, &signer()));
}

#[test]
fn files_protected_and_written_in_other_ways_are_signed() {
    for (file, password) in [
        ("restricted.pdf", None),
        ("locked-by-mupdf.pdf", Some("s3cret!")),
        ("locked-by-mupdf-streams.pdf", Some("s3cret!")),
        ("locked-by-mupdf-aes128.pdf", Some("s3cret!")),
        ("locked-by-ghostscript.pdf", Some("s3cret!")),
        ("locked-by-libreoffice.pdf", Some("s3cret!")),
        ("locked-and-signed.pdf", Some("s3cret!")),
        ("linearized.pdf", None),
        ("linearized-and-added-to.pdf", None),
        ("form-kinds.pdf", None),
        ("form-xfa.pdf", None),
        ("large-600-pages.pdf", None),
        ("brotli-content.pdf", None),
    ] {
        let (result, files) = run(Job { file, password, ..Job::default() }).unwrap_or_else(|error| panic!("{file}: {error} {:?}", error.detail));
        assert!(files[0].starts_with(&sample(file)), "{file}: what was there stays, byte for byte");
        let document = load(&files[0], password, false).unwrap_or_else(|_| panic!("{file}: the result does not open"));
        let found = signatures(&document);
        let (_, range, message) = found.last().unwrap_or_else(|| panic!("{file}: no signature"));
        assert!(holds(&files[0], range, message, &signer()), "{file}");
        assert_eq!((range[2] + range[3]) as usize, files[0].len(), "{file}");
        assert_eq!(stat(&result, "pages"), &Value::Int(document.get_pages().len() as i64), "{file}");
        assert!(matches!(document.dereference(document.catalog().unwrap().get(b"AcroForm").unwrap()).unwrap().1, Object::Dictionary(_)), "{file}");
    }
}

#[test]
fn every_usable_certificate_signs_a_file() {
    for (file, password, ..) in SIGNERS {
        let (result, files) = run(Job { certificate: Some((file, password)), ..Job::default() }).unwrap_or_else(|error| panic!("{file}: {error}"));
        let identity = pkcs12::open(&sample(file), password).unwrap();
        let document = load(&files[0], None, false).unwrap();
        let found = signatures(&document);
        assert!(holds(&files[0], &found[0].1, &found[0].2, &identity), "{file}");
        let expired = result.notes.iter().any(|note| note == "The signing certificate has expired; readers will flag the signature.");
        assert_eq!(expired, file == "signer-expired.p12", "{file}: {:?}", result.notes);
    }
    let (result, _) = run(Job { certificate: Some(("signer-future.p12", "future-pass")), ..Job::default() }).unwrap();
    assert!(result.notes.iter().any(|note| note == "The signing certificate is not valid yet; readers will flag the signature."), "{:?}", result.notes);
}

#[test]
fn certificates_that_cannot_be_used_are_answered_in_words() {
    let failure = |certificate: (&str, &str)| run(Job { certificate: Some(certificate), ..Job::default() }).err().unwrap();
    let wrong = failure(("signer.p12", "nope"));
    assert_eq!((wrong.code, wrong.message.as_str()), ("INVALID_CERTIFICATE", "The certificate could not be opened: the password for “signer.p12” is not correct."));
    let missing = failure(("signer.p12", ""));
    assert_eq!((missing.code, missing.message.as_str()), ("INVALID_CERTIFICATE", "“signer.p12” is protected with a password. Enter the certificate password to sign with it."));
    let other = failure(("report.pdf", "x"));
    assert_eq!(other.code, "INVALID_CERTIFICATE");
    assert!(other.message.starts_with("“report.pdf” is not a certificate file this tool can read."), "{}", other.message);
    assert!(failure(("certificate-without-key.p12", "p12-PASSWORD-7f3a")).message.starts_with("“certificate-without-key.p12” holds no private key."));
    assert!(failure(("signer-ed25519.p12", "ed-pass")).message.starts_with("“signer-ed25519.p12” holds an Ed25519 key, which this tool cannot sign with."));
    assert!(failure(("signer-p521.p12", "p521-pass")).message.starts_with("“signer-p521.p12” holds an elliptic-curve key on P-521, which this tool cannot sign with."));
    for refused in [failure(("signer.p12", "nope")), failure(("report.pdf", "x")), failure(("signer-ed25519.p12", "ed-pass"))] {
        assert_eq!(refused.code, "INVALID_CERTIFICATE");
        assert!(!refused.message.contains("nope") && !refused.message.contains("ed-pass"), "a password is never repeated");
    }
}

#[test]
fn files_that_cannot_be_read_are_answered_as_everywhere() {
    assert_eq!(run(Job { file: "not-really.pdf", ..Job::default() }).err().unwrap().code, "CORRUPT_FILE");
    assert_eq!(run(Job { file: "renamed-text.pdf", ..Job::default() }).err().unwrap().code, "CORRUPT_FILE");
    // A file whose table of objects had to be rebuilt - one that was cut short, one whose table
    // is damaged - is written anew before it is signed, as every tool writes it, and says so.
    for file in ["broken-xref.pdf", "truncated.pdf"] {
        let (result, files) = run(Job { file, ..Job::default() }).unwrap();
        assert!(!files[0].starts_with(&sample(file)[..2000]), "{file}");
        let document = load(&files[0], None, false).unwrap();
        let found = signatures(&document);
        assert!(holds(&files[0], &found[0].1, &found[0].2, &signer()), "{file}");
        assert_eq!((found[0].1[2] + found[0].1[3]) as usize, files[0].len(), "{file}");
        assert!(result.notes.iter().any(|note| note.contains("had a damaged structure and was repaired")), "{file}: {:?}", result.notes);
    }
}
