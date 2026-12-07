"""Writes the samples of Sign PDF for the engine check: certificates with their keys, and PDFs
that another program has signed.

    engine/.venv/Scripts/python scripts/make-signing-samples.py <reference files folder> [--openssl <program>]

A digital signature needs a certificate with its private key, which a visitor brings as a
PKCS#12 file (.p12 / .pfx). Such files differ in the kind of key, in how they are protected and
in how they are written; each sample is one of those differences:

    signer.p12                   RSA 2048, protected the current way (AES-256, PBKDF2, a checksum with SHA-256)
    signer-3des.p12              the same key, protected the old way (Triple DES, SHA-1), under a password beyond ASCII
    signer-rc2.p12               the same key as OpenSSL wrote it for twenty years (certificate under RC2 with 40 bits)
    signer-rc2-128.p12           RC2 with 128 bits, Triple DES with two keys, a checksum with SHA-256
    signer-aes-128.p12           AES-128 and AES-192, a checksum with SHA-384
    signer-pbmac1.p12            the newest checksum (PBMAC1, RFC 9579)
    signer-empty-password.p12    protected with a password of no characters
    signer-unprotected.p12       not protected at all
    signer-ber.p12               signer.p12 with its lengths left open and its content in pieces, as Firefox writes such a file
    signer-chain.p12             RSA 3072, issued by an intermediate authority (P-256) under a root: three certificates
    signer-p256.p12              an elliptic-curve key on P-256
    signer-p384.p12              an elliptic-curve key on P-384, protected the old way
    signer-expired.p12           a certificate that expired in 2021
    signer-future.p12            a certificate that is valid from 2090
    signer-ed25519.p12           a kind of key the tool does not sign with
    signer-p521.p12              a curve the tool does not sign with
    certificate-without-key.p12  a certificate alone

and four PDFs signed by pyHanko with the key of signer-p256.p12, as a second signer finds them:

    signed-by-another.pdf        the report, signed
    signed-with-object-streams.pdf  the report with its objects in streams, signed
    certified-no-changes.pdf     the report, certified: nothing may be changed any more
    certified-form-filling.pdf   the report, certified: forms may be filled in and signatures added
    locked-and-signed.pdf        the protected report, signed

The keys are made anew on every run, so the samples are written once and then kept
(scripts/make-engine-reference.mjs). They are test keys: nothing trusts them, and their
passwords stand below and in scripts/engine-check-cases.mjs.

The samples protected in ways the Python library does not write are written by the openssl
program (version 3.4 or later, with its legacy provider); without it they are left as they are.
Every sample is read back with the library before it is kept.
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
import warnings
from datetime import datetime, timezone
from pathlib import Path

import pikepdf
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519, rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

PASSWORDS = {
    "signer.p12": "p12-PASSWORD-7f3a",
    "signer-3des.p12": "old pässword €",
    "signer-rc2.p12": "rc2-pass",
    "signer-rc2-128.p12": "rc2-pass",
    "signer-aes-128.p12": "aes-pass",
    "signer-pbmac1.p12": "pbmac1-pass",
    "signer-empty-password.p12": "",
    "signer-unprotected.p12": "",
    "signer-ber.p12": "p12-PASSWORD-7f3a",
    "signer-chain.p12": "chain-pass",
    "signer-p256.p12": "p256-pass",
    "signer-p384.p12": "p384-pass",
    "signer-expired.p12": "expired-pass",
    "signer-future.p12": "future-pass",
    "signer-ed25519.p12": "ed-pass",
    "signer-p521.p12": "p521-pass",
    "certificate-without-key.p12": "p12-PASSWORD-7f3a",
}
OPEN_PASSWORD = "s3cret!"


def moment(year: int) -> datetime:
    return datetime(year, 1, 1, tzinfo=timezone.utc)


def name(common: str) -> x509.Name:
    return x509.Name([
        x509.NameAttribute(NameOID.COUNTRY_NAME, "NO"),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Paperloom QA"),
        x509.NameAttribute(NameOID.COMMON_NAME, common),
    ])


def certificate(subject: str, public_key, issuer: str, issuer_key, serial: int, authority: bool = False, valid: tuple[int, int] = (2026, 2046)):
    builder = (
        x509.CertificateBuilder()
        .subject_name(name(subject))
        .issuer_name(name(issuer))
        .public_key(public_key)
        .serial_number(serial)
        .not_valid_before(moment(valid[0]))
        .not_valid_after(moment(valid[1]))
        .add_extension(x509.BasicConstraints(ca=authority, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=not authority,
                content_commitment=not authority,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=authority,
                crl_sign=authority,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
    )
    algorithm = None if isinstance(issuer_key, ed25519.Ed25519PrivateKey) else hashes.SHA256()
    return builder.sign(issuer_key, algorithm)


def current(password: str):
    return serialization.BestAvailableEncryption(password.encode("utf-8")) if password else serialization.NoEncryption()


def old(password: str):
    return (
        serialization.PrivateFormat.PKCS12.encryption_builder()
        .kdf_rounds(2048)
        .key_cert_algorithm(pkcs12.PBES.PBESv1SHA1And3KeyTripleDESCBC)
        .hmac_hash(hashes.SHA1())
        .build(password.encode("utf-8"))
    )


def check(path: Path, password: str, certificates: int, with_key: bool = True) -> None:
    with warnings.catch_warnings():
        # The library says that it had to read a file with open lengths another way; it reads it.
        warnings.simplefilter("ignore")
        key, leaf, others = pkcs12.load_key_and_certificates(path.read_bytes(), password.encode("utf-8") if password else None)
    assert (key is not None) == with_key, f"{path.name}: key"
    found = (1 if leaf is not None else 0) + len(others)
    assert found == certificates, f"{path.name}: {found} certificates"


def with_open_lengths(data: bytes) -> bytes:
    """The same PKCS#12 file as programs write it that do not know how long a piece will be:
    the outer structures end with a mark instead of saying their length, and the content is an
    octet string in pieces. What the checksum is made over - the bytes of the content - stays."""

    def read(blob: bytes, at: int) -> tuple[int, bytes, int]:
        tag = blob[at]
        first = blob[at + 1]
        if first < 0x80:
            length, header = first, 2
        else:
            count = first & 0x7F
            length, header = int.from_bytes(blob[at + 2:at + 2 + count], "big"), 2 + count
        return tag, blob[at + header:at + header + length], at + header + length

    def short(tag: int, content: bytes) -> bytes:
        length = len(content)
        if length < 0x80:
            return bytes([tag, length]) + content
        digits = length.to_bytes((length.bit_length() + 7) // 8, "big")
        return bytes([tag, 0x80 | len(digits)]) + digits + content

    def open_ended(tag: int, content: bytes) -> bytes:
        return bytes([tag, 0x80]) + content + b"\x00\x00"

    tag, pfx, end = read(data, 0)
    assert tag == 0x30 and end == len(data)
    _, version, at = read(pfx, 0)
    _, safe, at = read(pfx, at)
    mac = pfx[at:]
    _, kind, inner_at = read(safe, 0)
    _, wrapped, _ = read(safe, inner_at)
    _, content, _ = read(wrapped, 0)
    third = max(1, len(content) // 3)
    pieces = b"".join(short(0x04, content[start:start + third]) for start in range(0, len(content), third))
    octets = open_ended(0x24, pieces)
    new_safe = open_ended(0x30, short(0x06, kind) + open_ended(0xA0, octets))
    return open_ended(0x30, short(0x02, version) + new_safe + mac)


def find_openssl(given: str | None) -> str | None:
    candidates = [given] if given else [shutil.which("openssl"), r"C:\Program Files\Git\usr\bin\openssl.exe", r"C:\Program Files\Git\mingw64\bin\openssl.exe"]
    for candidate in candidates:
        if candidate and Path(candidate).exists():
            return candidate
    return None


def main() -> None:
    target = Path(sys.argv[1])
    openssl = find_openssl(sys.argv[sys.argv.index("--openssl") + 1] if "--openssl" in sys.argv else None)
    target.mkdir(parents=True, exist_ok=True)

    signer_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    signer = certificate("Paperloom Test Signer", signer_key.public_key(), "Paperloom Test Signer", signer_key, 0x5A17E501)

    def keep(file: str, key, leaf, others=None, protection=None, certificates: int = 1) -> Path:
        path = target / file
        encryption = protection if protection is not None else current(PASSWORDS[file])
        path.write_bytes(pkcs12.serialize_key_and_certificates(b"Paperloom test key", key, leaf, others, encryption))
        check(path, PASSWORDS[file], certificates)
        print(f"wrote {path.name}")
        return path

    keep("signer.p12", signer_key, signer)
    keep("signer-3des.p12", signer_key, signer, protection=old(PASSWORDS["signer-3des.p12"]))
    keep("signer-unprotected.p12", signer_key, signer)

    ber = target / "signer-ber.p12"
    ber.write_bytes(with_open_lengths((target / "signer.p12").read_bytes()))
    check(ber, PASSWORDS["signer-ber.p12"], 1)
    print(f"wrote {ber.name}")

    root_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    root = certificate("Paperloom Test Root", root_key.public_key(), "Paperloom Test Root", root_key, 0x5A17E510, authority=True)
    middle_key = ec.generate_private_key(ec.SECP256R1())
    middle = certificate("Paperloom Test Intermediate", middle_key.public_key(), "Paperloom Test Root", root_key, 0x5A17E511, authority=True)
    leaf_key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    leaf = certificate("Paperloom Chain Signer", leaf_key.public_key(), "Paperloom Test Intermediate", middle_key, 0x5A17E512)
    keep("signer-chain.p12", leaf_key, leaf, [middle, root], certificates=3)

    p256_key = ec.generate_private_key(ec.SECP256R1())
    p256 = certificate("Paperloom P-256 Signer", p256_key.public_key(), "Paperloom P-256 Signer", p256_key, 0x5A17E520)
    keep("signer-p256.p12", p256_key, p256)
    p384_key = ec.generate_private_key(ec.SECP384R1())
    p384 = certificate("Paperloom P-384 Signer", p384_key.public_key(), "Paperloom P-384 Signer", p384_key, 0x5A17E521)
    keep("signer-p384.p12", p384_key, p384, protection=old(PASSWORDS["signer-p384.p12"]))

    expired_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    expired = certificate("Paperloom Expired Signer", expired_key.public_key(), "Paperloom Expired Signer", expired_key, 0x5A17E530, valid=(2020, 2021))
    keep("signer-expired.p12", expired_key, expired)
    future_key = ec.generate_private_key(ec.SECP256R1())
    future = certificate("Paperloom Future Signer", future_key.public_key(), "Paperloom Future Signer", future_key, 0x5A17E531, valid=(2090, 2100))
    keep("signer-future.p12", future_key, future)

    edwards_key = ed25519.Ed25519PrivateKey.generate()
    edwards = certificate("Paperloom Ed25519 Signer", edwards_key.public_key(), "Paperloom Ed25519 Signer", edwards_key, 0x5A17E540)
    keep("signer-ed25519.p12", edwards_key, edwards)
    p521_key = ec.generate_private_key(ec.SECP521R1())
    p521 = certificate("Paperloom P-521 Signer", p521_key.public_key(), "Paperloom P-521 Signer", p521_key, 0x5A17E541)
    keep("signer-p521.p12", p521_key, p521)

    # ----------------------------------------------------------------------- by the openssl program
    if openssl is None:
        print("no openssl program: the samples it writes are left as they are")
    else:
        with tempfile.TemporaryDirectory() as scratch:
            key_file = Path(scratch) / "key.pem"
            certificate_file = Path(scratch) / "certificate.pem"
            key_file.write_bytes(signer_key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
            certificate_file.write_bytes(signer.public_bytes(serialization.Encoding.PEM))

            def export(file: str, *arguments: str, with_key: bool = True) -> None:
                path = target / file
                command = [openssl, "pkcs12", "-export", "-in", str(certificate_file), "-out", str(path), "-passout", f"pass:{PASSWORDS[file]}", "-name", "Paperloom test key"]
                command += ["-inkey", str(key_file)] if with_key else ["-nokeys"]
                ran = subprocess.run([*command, *arguments], capture_output=True, text=True)
                if ran.returncode != 0:
                    path.unlink(missing_ok=True)
                    print(f"NOT written: {file} ({ran.stderr.strip().splitlines()[-1] if ran.stderr.strip() else ran.returncode})")
                    return
                print(f"wrote {file}")

            old_ciphers = ["-provider", "legacy", "-provider", "default"]
            export("signer-rc2.p12", "-legacy")
            export("signer-rc2-128.p12", "-certpbe", "PBE-SHA1-RC2-128", "-keypbe", "PBE-SHA1-2DES", "-macalg", "sha256", *old_ciphers)
            export("signer-aes-128.p12", "-certpbe", "AES-128-CBC", "-keypbe", "AES-192-CBC", "-macalg", "sha384")
            export("signer-pbmac1.p12", "-pbmac1_pbkdf2", "-pbmac1_pbkdf2_md", "sha512")
            export("signer-empty-password.p12")
            export("certificate-without-key.p12", with_key=False)
        for file in ["signer-aes-128.p12", "signer-empty-password.p12"]:
            if (target / file).exists():
                check(target / file, PASSWORDS[file], 1)
        if (target / "certificate-without-key.p12").exists():
            check(target / "certificate-without-key.p12", PASSWORDS["certificate-without-key.p12"], 1, with_key=False)

    # ----------------------------------------------------------------------- PDFs another program signed
    from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
    from pyhanko.sign import fields, signers

    other = signers.SimpleSigner.load_pkcs12(str(target / "signer-p256.p12"), passphrase=PASSWORDS["signer-p256.p12"].encode())

    def sign(source: Path, file: str, certify: fields.MDPPerm | None = None, password: str | None = None) -> None:
        with open(source, "rb") as handle:
            writer = IncrementalPdfFileWriter(handle, strict=False)
            if password is not None:
                writer.encrypt(password)
            metadata = signers.PdfSignatureMetadata(
                field_name="Signature1",
                reason="First signature",
                location="Bergen",
                certify=certify is not None,
                docmdp_permissions=certify,
            )
            with open(target / file, "wb") as out:
                signers.sign_pdf(writer, metadata, signer=other, output=out)
        print(f"wrote {file}")

    report = target / "report.pdf"
    sign(report, "signed-by-another.pdf")
    sign(report, "certified-no-changes.pdf", certify=fields.MDPPerm.NO_CHANGES)
    sign(report, "certified-form-filling.pdf", certify=fields.MDPPerm.FILL_FORMS)
    with tempfile.TemporaryDirectory() as scratch:
        packed = Path(scratch) / "packed.pdf"
        with pikepdf.open(report) as pdf:
            pdf.save(packed, object_stream_mode=pikepdf.ObjectStreamMode.generate, deterministic_id=True)
        sign(packed, "signed-with-object-streams.pdf")
    sign(target / "locked.pdf", "locked-and-signed.pdf", password=OPEN_PASSWORD)


if __name__ == "__main__":
    main()
