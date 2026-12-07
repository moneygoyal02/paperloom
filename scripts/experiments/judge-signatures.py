"""Signs with the engine's native program and lets programs that had no part in it judge the result.

    engine/.venv/Scripts/python scripts/experiments/judge-signatures.py [--engine <program>] [--openssl <program>] [--keep <folder>]

The engine's own tests say that a signature it made holds (local-engine/crates/sign/src/tests.rs),
with the engine's own code. That proves little about what a PDF reader will make of the file. So
every kind of job - every kind of certificate file, and files as other programs write, protect
and sign them - is signed here, and the results are given to four programs from other authors:

    pyHanko   reads the PDF with its own reader, checks the signature with the Python
              cryptography library, says what the signature covers, and judges what was added to
              the file after an earlier signature
    OpenSSL   (the openssl program, when there is one) checks the signed message over the bytes
              the signature names, against the certificate - as a second implementation of the
              cryptography
    qpdf      (through pikepdf) reads the whole file and lists what is wrong with its structure
    MuPDF     (through PyMuPDF) opens the file, counts its pages and names its signature fields

For every result, one byte of the file is changed as well: the signature then has to be
reported as broken.

The samples are those of the engine check (tests/engine/reference/files). Nothing is written
beside a folder of temporary files. The verdicts are in docs/19-phase-4b-verification.md.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import warnings
from pathlib import Path

import pikepdf
import pymupdf
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.serialization import pkcs12
from pyhanko.keys import load_cert_from_pemder
from pyhanko.pdf_utils.reader import PdfFileReader
from pyhanko.sign.fields import MDPPerm
from pyhanko.sign.validation import validate_pdf_signature
from pyhanko_certvalidator import ValidationContext

PROJECT = Path(__file__).resolve().parents[2]
FILES = PROJECT / "tests" / "engine" / "reference" / "files"
NOW = "D:20261206205053+05'30'"
# The moment NOW names, in seconds since 1970: OpenSSL judges the certificates at that moment.
NOW_SECONDS = "1796570453"
OPEN = "s3cret!"
MAIN = ("signer.p12", "p12-PASSWORD-7f3a")
TEXT = [{"type": "text", "page": 1, "x": 0.1, "y": 0.8, "text": "Signed by Dana Whitfield", "fontSize": 10}]

# name, file, (certificate, its password), options, password of the file, signatures in the result
JOBS = [
    ("a certificate alone", "report.pdf", MAIN, {"reason": "Approval", "location": "Oslo", "signerName": "Dana Whitfield"}, None, 1),
    ("certified", "report.pdf", MAIN, {"lockDocument": True}, None, 1),
    ("with a text placed", "report.pdf", MAIN, {"elements": TEXT}, None, 1),
    ("with a text placed, certified", "report.pdf", MAIN, {"elements": TEXT, "lockDocument": True}, None, 1),
    ("under triple des", "report.pdf", ("signer-3des.p12", "old pässword €"), {}, None, 1),
    ("under rc2", "report.pdf", ("signer-rc2.p12", "rc2-pass"), {}, None, 1),
    ("under rc2 with 128 bits", "report.pdf", ("signer-rc2-128.p12", "rc2-pass"), {}, None, 1),
    ("under aes-128", "report.pdf", ("signer-aes-128.p12", "aes-pass"), {}, None, 1),
    ("under the newest checksum", "report.pdf", ("signer-pbmac1.p12", "pbmac1-pass"), {}, None, 1),
    ("under an empty password", "report.pdf", ("signer-empty-password.p12", ""), {}, None, 1),
    ("not protected", "report.pdf", ("signer-unprotected.p12", ""), {}, None, 1),
    ("written with open lengths", "report.pdf", ("signer-ber.p12", "p12-PASSWORD-7f3a"), {}, None, 1),
    ("a chain of three", "report.pdf", ("signer-chain.p12", "chain-pass"), {}, None, 1),
    ("a key on p-256", "report.pdf", ("signer-p256.p12", "p256-pass"), {}, None, 1),
    ("a key on p-384", "report.pdf", ("signer-p384.p12", "p384-pass"), {}, None, 1),
    ("an expired certificate", "report.pdf", ("signer-expired.p12", "expired-pass"), {}, None, 1),
    ("beside another signature", "signed-by-another.pdf", MAIN, {}, None, 2),
    ("beside one, in object streams", "signed-with-object-streams.pdf", MAIN, {}, None, 2),
    ("after a certification", "certified-form-filling.pdf", MAIN, {}, None, 2),
    ("protected (qpdf, aes-256)", "locked.pdf", MAIN, {"reason": "Approval"}, OPEN, 1),
    ("protected, with a text placed", "locked.pdf", MAIN, {"elements": TEXT}, OPEN, 1),
    ("protected and signed before", "locked-and-signed.pdf", MAIN, {}, OPEN, 2),
    ("restricted, opens freely", "restricted.pdf", MAIN, {}, None, 1),
    ("protected by mupdf", "locked-by-mupdf.pdf", MAIN, {}, OPEN, 1),
    ("protected by mupdf, streams only", "locked-by-mupdf-streams.pdf", MAIN, {}, OPEN, 1),
    ("protected by mupdf, aes-128", "locked-by-mupdf-aes128.pdf", MAIN, {}, OPEN, 1),
    ("protected by ghostscript", "locked-by-ghostscript.pdf", MAIN, {}, OPEN, 1),
    ("protected by libreoffice", "locked-by-libreoffice.pdf", MAIN, {}, OPEN, 1),
    ("linearized", "linearized.pdf", MAIN, {}, None, 1),
    ("linearized and added to", "linearized-and-added-to.pdf", MAIN, {}, None, 1),
    ("a form with an empty signature field", "form-kinds.pdf", MAIN, {}, None, 1),
    ("a form in xfa", "form-xfa.pdf", MAIN, {}, None, 1),
    ("600 pages", "large-600-pages.pdf", MAIN, {}, None, 1),
    ("content packed with brotli", "brotli-content.pdf", MAIN, {}, None, 1),
    ("a broken table of objects", "broken-xref.pdf", MAIN, {}, None, 1),
    ("cut short", "truncated.pdf", MAIN, {}, None, 1),
]
# Written anew before they are signed: the result is not the file that came with something added.
WRITTEN_ANEW = {"with a text placed", "with a text placed, certified", "protected, with a text placed", "a broken table of objects", "cut short"}
# qpdf as pikepdf brings it does not read page content packed with Brotli.
NOT_FOR_QPDF = {"content packed with brotli"}


def argument(name: str) -> str | None:
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else None


def find_openssl() -> str | None:
    for candidate in [argument("--openssl"), shutil.which("openssl"), r"C:\Program Files\Git\usr\bin\openssl.exe", r"C:\Program Files\Git\mingw64\bin\openssl.exe"]:
        if candidate and Path(candidate).exists():
            return candidate
    return None


def certificates_of(name: str, password: str, folder: Path) -> list[Path]:
    """The certificates of a sample as PEM files: the signer's first, then those of its issuers."""
    # OpenSSL, which reads these files for the Python library, no longer opens RC2 unasked; the
    # same key and certificate stand in signer.p12.
    source, secret = (MAIN if name.startswith("signer-rc2") else (name, password))
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        _, leaf, others = pkcs12.load_key_and_certificates((FILES / source).read_bytes(), secret.encode("utf-8") if secret else None)
    paths = []
    for index, found in enumerate([leaf, *others]):
        path = folder / f"{name}-{index}.pem"
        path.write_bytes(found.public_bytes(serialization.Encoding.PEM))
        paths.append(path)
    return paths


def sign(engine: Path, folder: Path, file: str, certificate: tuple[str, str], options: dict, file_password: str | None) -> tuple[dict, Path | None]:
    out = folder / "out"
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir()
    job = {
        "tool": "sign-pdf",
        "options": {"now": NOW, "certificatePassword": certificate[1], **options},
        "outputDir": str(out),
        "seed": "judge",
        "inputs": [
            {"path": str(FILES / file), "name": file, "password": file_password},
            {"path": str(FILES / certificate[0]), "name": certificate[0], "role": "asset", "key": "certificate"},
        ],
    }
    ran = subprocess.run([str(engine)], input=json.dumps(job), capture_output=True, text=True, encoding="utf-8")
    answer = json.loads(ran.stdout.strip().splitlines()[-1])
    made = sorted(out.glob("*.pdf"))
    return answer, (made[0] if made else None)


def by_pyhanko(path: Path, pems: list[Path], file_password: str | None, expected: int) -> dict:
    with open(path, "rb") as handle:
        reader = PdfFileReader(handle, strict=False)
        if reader.encrypted:
            reader.decrypt(file_password or "")
        signatures = reader.embedded_signatures
        last = signatures[-1]
        context = ValidationContext(trust_roots=[load_cert_from_pemder(str(pems[-1]))], other_certs=[load_cert_from_pemder(str(pem)) for pem in pems[1:-1]])
        status = validate_pdf_signature(last, context)
        verdict = {
            "count": len(signatures) == expected,
            "intact": status.intact,
            "valid": status.valid,
            "trusted": status.trusted,
            "whole file": status.coverage.name == "ENTIRE_FILE",
            "certifies": last.docmdp_level == MDPPerm.NO_CHANGES,
            "range": [int(number) for number in last.sig_object["/ByteRange"]],
            "message": bytes(last.pkcs7_content),
        }
        if len(signatures) > 1:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                earlier = validate_pdf_signature(signatures[0], ValidationContext(allow_fetching=False))
            verdict["earlier"] = earlier.intact and earlier.valid and earlier.docmdp_ok and earlier.coverage.name == "ENTIRE_REVISION" and earlier.modification_level.name in ("LTA_UPDATES", "FORM_FILLING")
        return verdict


def by_openssl(openssl: str, data: bytes, verdict: dict, pems: list[Path], scratch: Path) -> bool:
    start, length, resume, rest = verdict["range"]
    covered = scratch / "covered.bin"
    covered.write_bytes(data[start:start + length] + data[resume:resume + rest])
    message = verdict["message"]
    # The message without the zeros that fill the room kept for it.
    size = 2 + (message[1] & 0x7F) + int.from_bytes(message[2:2 + (message[1] & 0x7F)], "big") if message[1] & 0x80 else 2 + message[1]
    (scratch / "message.der").write_bytes(message[:size])
    (scratch / "others.pem").write_bytes(b"".join(pem.read_bytes() for pem in pems[1:]) or pems[0].read_bytes())
    ran = subprocess.run(
        [openssl, "cms", "-verify", "-binary", "-inform", "DER", "-in", str(scratch / "message.der"), "-content", str(covered), "-CAfile", str(pems[-1]), "-certfile", str(scratch / "others.pem"), "-purpose", "any", "-attime", NOW_SECONDS, "-out", str(scratch / "out.bin")],
        capture_output=True,
        text=True,
    )
    return ran.returncode == 0 and "Verification successful" in ran.stderr


def by_qpdf(path: Path, file_password: str | None) -> bool:
    with pikepdf.open(path, password=file_password or "") as pdf:
        return len(pdf.pages) > 0 and not pdf.check_pdf_syntax()


def by_mupdf(path: Path, file_password: str | None, field: str) -> bool:
    document = pymupdf.open(str(path))
    try:
        if document.needs_pass and not document.authenticate(file_password or ""):
            return False
        signed = [widget.field_name for page in document for widget in page.widgets() if widget.field_type == pymupdf.PDF_WIDGET_TYPE_SIGNATURE and widget.is_signed]
        return document.page_count > 0 and document.get_sigflags() == 3 and field in signed
    finally:
        document.close()


def main() -> None:
    engine = Path(argument("--engine") or PROJECT / "local-engine" / "target" / "release" / ("paperloom-engine.exe" if sys.platform == "win32" else "paperloom-engine"))
    openssl = find_openssl()
    kept = argument("--keep")
    folder = Path(kept) if kept else Path(tempfile.mkdtemp(prefix="paperloom-signatures-"))
    folder.mkdir(parents=True, exist_ok=True)
    print(f"engine: {engine}")
    print(f"openssl: {subprocess.run([openssl, 'version'], capture_output=True, text=True).stdout.strip() if openssl else 'none found - its column stays empty'}")
    failed = 0
    print(f"{'job':38} {'bytes':>8}  pyHanko  OpenSSL  qpdf  MuPDF  tampered  as it came  earlier")
    for name, file, certificate, options, file_password, expected in JOBS:
        answer, path = sign(engine, folder, file, certificate, options, file_password)
        if path is None:
            print(f"{name:38} NOT SIGNED: {json.dumps(answer)[:200]}")
            failed += 1
            continue
        data = path.read_bytes()
        pems = certificates_of(certificate[0], certificate[1], folder)
        verdict = by_pyhanko(path, pems, file_password, expected)
        expired = certificate[0] == "signer-expired.p12"
        hanko = verdict["count"] and verdict["intact"] and verdict["valid"] and verdict["trusted"] and verdict["whole file"] and verdict["certifies"] == bool(options.get("lockDocument"))
        # An expired certificate is the one thing OpenSSL has to turn away, at the moment the signature names.
        ssl = None if openssl is None else by_openssl(openssl, data, verdict, pems, folder) != expired
        qpdf = None if name in NOT_FOR_QPDF else by_qpdf(path, file_password)
        mupdf = by_mupdf(path, file_password, answer["stats"]["digitalSignature"]["field"])
        # One byte changed, in the part of the file that was there before the signature.
        changed = bytearray(data)
        changed[verdict["range"][1] // 2] ^= 0x01
        tampered = folder / "tampered.pdf"
        tampered.write_bytes(bytes(changed))
        try:
            broken = not by_pyhanko(tampered, pems, file_password, expected)["intact"]
        except Exception:  # noqa: BLE001 - a file that cannot be read any more is not an intact signature either
            broken = True
        came = data.startswith((FILES / file).read_bytes())
        as_it_came = came != (name in WRITTEN_ANEW)
        earlier = verdict.get("earlier")
        row = [hanko, ssl, qpdf, mupdf, broken, as_it_came, earlier]
        failed += sum(1 for value in row if value is False)
        word = lambda value: "-" if value is None else ("yes" if value else "NO")  # noqa: E731
        print(f"{name:38} {len(data):>8}  {word(hanko):7}  {word(ssl):7}  {word(qpdf):4}  {word(mupdf):5}  {word(broken):8}  {('yes' if came else 'anew') if as_it_came else 'NO':10}  {word(earlier)}")
    if not kept:
        shutil.rmtree(folder, ignore_errors=True)
    print(f"{len(JOBS)} jobs; {failed} verdicts against them")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
