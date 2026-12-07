"""Makes the files the browser tests of the local tools work with, and says what is in them.

    python tests/ui/make_local_files.py <samples folder> <target folder> [--markers]

The files come from the generated samples (engine/tests/export_samples.py). Without ``--markers``
they are copied under their own names. With it, every file gets a name that occurs nowhere else,
and every PDF and picture that can carry one gets random strings in its text and in its details -
the network test then looks for all of them in everything the browser sends
(docs/09-phase-2-plan.md, section 7.3, "Markers").

Prints one JSON object: ``files`` (what each file is used as -> its path), ``secrets`` (what the
tests type: passwords, the text of a watermark) and ``markers`` (every random string, with what it
stands for).
"""

from __future__ import annotations

import json
import secrets
import shutil
import struct
import sys
import zipfile
import zlib
from pathlib import Path

import pymupdf
from PIL import Image

# What each file is used as, and the sample it is made from.
SOURCES = {
    "report": "report.pdf",
    "appendix": "appendix.pdf",
    "mixed": "mixed-sizes.pdf",
    "photos": "photos.pdf",
    "scanned": "scanned.pdf",
    "locked": "locked.pdf",
    "brokenXref": "broken-xref.pdf",
    "notPdf": "not-really.pdf",
    "landscape": "landscape.jpg",
    "phonePhoto": "phone-photo.jpg",
    "logo": "logo.png",
    "fax": "fax.tiff",
    "text": "notes.txt",
    "form": "form.pdf",
    "annotated": "annotated.pdf",
    "long": "large-600-pages.pdf",
    # A record with a name, an e-mail address, a phone and a card number and a photograph; and
    # the report in a second version (two words changed on page 2, a page added).
    "letter": "customer-letter.pdf",
    "reportV2": "report-v2.pdf",
}
# Office documents: written by scripts/office-check-samples.mjs for the check of the engine
# (tests/engine/reference/files). With markers, a line of each is replaced by a random string.
OFFICE_SOURCES = {
    "word": ("word-looks.docx", "word/document.xml", "Words of the body under the first heading."),
    # The first column is made wide enough for the marker: a cell beside one that holds something shows no more of its text than fits.
    "workbook": ("excel-currencies.xlsx", "xl/worksheets/sheet1.xml", "Amount 1", ('<col min="1" max="1" width="12.7109375"', '<col min="1" max="1" width="24.7109375"')),
    "slides": ("ppt-master-hidden.pptx", "ppt/slides/slide2.xml", "Words of the second slide, above the band of its master."),
}
# Sign PDF: two certificates with their keys - an RSA key and one on the curve P-256 -, with the
# passwords of their files and the names in them, and a PDF that another program has signed
# (scripts/make-signing-samples.py writes them for the check of the engine). With markers, the
# certificates are made anew here: a name, a password and a file name that occur nowhere else.
CERTIFICATES = {
    "certificate": ("signer.p12", "p12-PASSWORD-7f3a", "Paperloom Test Signer", "rsa"),
    "certificateEc": ("signer-p256.p12", "p256-pass", "Paperloom P-256 Signer", "p256"),
}
SIGNED_BY_ANOTHER = ("signed-by-another.pdf", "Paperloom P-256 Signer")
# A book, for EPUB to PDF: what it says of itself, and a line of its text.
BOOK = "novella.epub"
BOOK_SAYS = ("The Lighthouse", "Mara Voss", "The lighthouse keeper counted the ships each evening.")
# Passwords of the generated samples (engine/tests/conftest.py).
SAMPLE_PASSWORD = "s3cret!"
# Pictures that take the engine a moment each: a task long enough to be cancelled by hand.
SLOW_PICTURES = 12


class Markers:
    """Random strings that occur nowhere else, each with a note of what it stands for."""

    def __init__(self, wanted: bool) -> None:
        self.wanted = wanted
        self.known: list[dict[str, str]] = []

    def new(self, what: str) -> str:
        value = "PLM" + secrets.token_hex(8).upper()
        self.known.append({"value": value, "what": what})
        return value


def slow_picture(path: Path, seed: int) -> None:
    """A picture of many pixels in a small file: decoding and packing it again takes a moment.

    Coarse noise, enlarged eight times without smoothing: 29 MB of pixels that a PNG stores in
    about a megabyte.
    """
    width, height = 3600, 2700
    small = (width // 8, height // 8)
    channels = [Image.effect_noise(small, 40 + 3 * seed + index).resize((width, height), Image.Resampling.NEAREST) for index in range(3)]
    Image.merge("RGB", channels).save(path, format="PNG", compress_level=6)


def pdf_with_markers(source: Path, target: Path, markers: Markers, what: str, password: tuple[str, str] | None = None) -> str:
    """Writes the file with markers in it, and gives back the one that is a line of text on its first page."""
    document = pymupdf.open(source)
    if document.needs_pass:
        document.authenticate(SAMPLE_PASSWORD)
    details = dict(document.metadata or {})
    details["title"] = markers.new(f"the title in the details of {what}")
    details["author"] = markers.new(f"the author in the details of {what}")
    document.set_metadata({key: value for key, value in details.items() if key in {"title", "author", "subject", "keywords", "creator", "producer"} and isinstance(value, str)})
    # Written into the page as it is typed here, and left uncompressed, so that it could be found
    # in a copy of the file.
    line = markers.new(f"a line of text on page 1 of {what}")
    document[0].insert_text((36, 24), line, fontsize=6)
    if password:
        document.save(target, deflate=False, encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw=password[0], owner_pw=password[1])
    else:
        document.save(target, deflate=False)
    document.close()
    return line


def office_with_marker(source: Path, target: Path, part: str, line: str, marker: str, also: tuple[str, str] | None = None) -> None:
    """Writes the document with one line of its text replaced by the marker (and, where given, one more change to that part)."""
    with zipfile.ZipFile(source) as archive:
        parts = [(info.filename, archive.read(info.filename)) for info in archive.infolist()]
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in parts:
            if name == part:
                text = data.decode("utf-8")
                if text.count(line) != 1:
                    raise SystemExit(f"{source.name}: {part} does not hold the line that is to carry a marker exactly once")
                text = text.replace(line, marker)
                if also is not None:
                    if text.count(also[0]) != 1:
                        raise SystemExit(f"{source.name}: {part} does not hold what is to be changed with the marker exactly once")
                    text = text.replace(also[0], also[1])
                data = text.encode("utf-8")
            archive.writestr(name, data)


def certificate_file(target: Path, common_name: str, password: str, kind: str) -> None:
    """Writes a PKCS#12 file with a new key and a certificate of its own for it, as a visitor brings one."""
    from datetime import datetime, timedelta, timezone

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec, rsa
    from cryptography.hazmat.primitives.serialization import pkcs12
    from cryptography.x509.oid import NameOID

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048) if kind == "rsa" else ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([
        x509.NameAttribute(NameOID.COUNTRY_NAME, "NO"),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Paperloom QA"),
        x509.NameAttribute(NameOID.COMMON_NAME, common_name),
    ])
    today = datetime.now(timezone.utc)
    usage = x509.KeyUsage(
        digital_signature=True,
        content_commitment=True,
        key_encipherment=False,
        data_encipherment=False,
        key_agreement=False,
        key_cert_sign=False,
        crl_sign=False,
        encipher_only=False,
        decipher_only=False,
    )
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(today - timedelta(days=1))
        .not_valid_after(today + timedelta(days=3650))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(usage, critical=True)
        .sign(key, hashes.SHA256())
    )
    protection = serialization.BestAvailableEncryption(password.encode("utf-8"))
    target.write_bytes(pkcs12.serialize_key_and_certificates(b"Paperloom test key", key, certificate, None, protection))


def signed_by_another(source: Path, target: Path, certificate: Path, password: str) -> None:
    """Signs a PDF with pyHanko, which adds its signature to the file as it is: a file as a second signer finds it."""
    from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
    from pyhanko.sign import signers

    signer = signers.SimpleSigner.load_pkcs12(str(certificate), passphrase=password.encode("utf-8"))
    with open(source, "rb") as handle:
        writer = IncrementalPdfFileWriter(handle, strict=False)
        metadata = signers.PdfSignatureMetadata(field_name="Signature1", reason="First signature", location="Bergen")
        with open(target, "wb") as out:
            signers.sign_pdf(writer, metadata, signer=signer, output=out)


def book_with_markers(source: Path, target: Path, markers: Markers, what: str) -> tuple[str, str, str]:
    """Writes the book with a title, an author and a line of text that occur nowhere else - not compressed, so that they could be found in a copy of the file. Returns the three."""
    with zipfile.ZipFile(source) as archive:
        parts = [(info.filename, archive.read(info.filename)) for info in archive.infolist()]
    title = markers.new(f"the title in the details of {what}")
    author = markers.new(f"the author in the details of {what}")
    line = markers.new(f"a line of text in {what}")
    changes = {
        "OEBPS/content.opf": [(BOOK_SAYS[0], title), (BOOK_SAYS[1], author)],
        "OEBPS/chapter1.xhtml": [("</body>", f"<p>{line}</p></body>")],
    }
    with zipfile.ZipFile(target, "w", zipfile.ZIP_STORED) as archive:
        for name, data in parts:
            for old, new in changes.get(name, []):
                text = data.decode("utf-8")
                if text.count(old) != 1:
                    raise SystemExit(f"{source.name}: {name} does not hold what is to carry a marker exactly once")
                data = text.replace(old, new).encode("utf-8")
            archive.writestr(name, data)
    return title, author, line


def jpeg_with_marker(source: Path, target: Path, marker: str) -> None:
    data = source.read_bytes()
    comment = marker.encode("ascii")
    # A comment segment directly after the start of the picture.
    target.write_bytes(data[:2] + b"\xff\xfe" + struct.pack(">H", len(comment) + 2) + comment + data[2:])


def png_with_marker(source: Path, target: Path, marker: str) -> None:
    data = source.read_bytes()
    body = b"Comment\x00" + marker.encode("ascii")
    chunk = struct.pack(">I", len(body)) + b"tEXt" + body + struct.pack(">I", zlib.crc32(b"tEXt" + body) & 0xFFFFFFFF)
    end = data.rindex(b"IEND") - 4
    target.write_bytes(data[:end] + chunk + data[end:])


def main() -> None:
    samples = Path(sys.argv[1])
    target = Path(sys.argv[2])
    markers = Markers("--markers" in sys.argv[3:])
    shutil.rmtree(target, ignore_errors=True)
    target.mkdir(parents=True)

    files: dict[str, str] = {}
    secrets_typed = {
        "samplePassword": SAMPLE_PASSWORD,
        "wrongPassword": "not-it",
        "password": "a long enough password",
        "ownerPassword": "another long password",
        "watermark": "DRAFT COPY",
        "numbering": "Sheet",
        # What is typed onto pages, into remarks and into the fields of a form.
        "typed": "Typed on this device",
        "note": "Check the totals",
        "comment": "Reviewed and found in order",
        "formName": "Grace Hopper",
        "formNotes": "Typed into the form",
        # A phrase of the report that is looked for, to be highlighted.
        "phrase": "committee",
        # Sign PDF: what is typed beside the certificate, and a password that is not the one of its file.
        "signerName": "Dana Whitfield",
        "reason": "Approval",
        "location": "Oslo",
        "wrongCertificatePassword": "not-the-password",
        # HTML to PDF: the name of the file that is written for it, its title, a line of it, and a line that is pasted.
        "htmlName": "quarterly-report",
        "htmlTitle": "Quarterly report",
        "htmlLine": "Revenue grew by twelve percent.",
        "pastedLine": "Pasted on this device",
    }
    if markers.wanted:
        secrets_typed["samplePassword"] = markers.new("the password of the protected sample file")
        secrets_typed["wrongPassword"] = markers.new("a wrong password that is typed first")
        secrets_typed["password"] = markers.new("the password typed into Protect PDF")
        secrets_typed["ownerPassword"] = markers.new("the permissions password typed into Change permissions")
        secrets_typed["watermark"] = markers.new("the text typed as a watermark")
        secrets_typed["numbering"] = markers.new("the text typed in front of the page numbers")
        secrets_typed["typed"] = markers.new("the text typed onto a page")
        secrets_typed["note"] = markers.new("the text typed into a sticky note")
        secrets_typed["comment"] = markers.new("the text typed into a comment")
        secrets_typed["formName"] = markers.new("the name typed into a field of the form")
        secrets_typed["formNotes"] = markers.new("the notes typed into a field of the form")
        secrets_typed["signerName"] = markers.new("the name of the signer typed into Sign PDF")
        secrets_typed["reason"] = markers.new("the reason typed into Sign PDF")
        secrets_typed["location"] = markers.new("the location typed into Sign PDF")
        secrets_typed["wrongCertificatePassword"] = markers.new("a wrong password for the certificate that is typed first")
        secrets_typed["htmlName"] = markers.new("the name of the HTML file")
        secrets_typed["htmlTitle"] = markers.new("the title of the HTML file")
        secrets_typed["htmlLine"] = markers.new("a line of text in the HTML file")
        secrets_typed["pastedLine"] = markers.new("a line of the HTML code that is pasted")

    for key, name in SOURCES.items():
        source = samples / name
        if not markers.wanted:
            destination = target / name
            shutil.copyfile(source, destination)
            files[key] = str(destination)
            continue
        suffix = source.suffix
        destination = target / f"{markers.new(f'the name of the file used as {key}')}{suffix}"
        what = f"the file used as {key}"
        if key == "locked":
            pdf_with_markers(samples / "report.pdf", destination, markers, what, (secrets_typed["samplePassword"], markers.new("the owner password of the protected sample file")))
        elif suffix == ".pdf" and key not in {"brokenXref", "notPdf"}:
            line = pdf_with_markers(source, destination, markers, what)
            if key == "report":
                # The phrase that is looked for in the report is one that occurs nowhere else.
                secrets_typed["phrase"] = line
        elif suffix == ".jpg":
            jpeg_with_marker(source, destination, markers.new(f"a comment inside {what}"))
        elif suffix == ".png":
            png_with_marker(source, destination, markers.new(f"a comment inside {what}"))
        elif suffix == ".pdf":
            # Damaged on purpose: left as it is, with a marker after its end.
            destination.write_bytes(source.read_bytes() + b"\n%" + markers.new(f"a comment at the end of {what}").encode("ascii") + b"\n")
        elif suffix == ".txt":
            # Plain text: a line of its own at the end.
            destination.write_bytes(source.read_bytes().rstrip(b"\r\n") + b"\r\n" + markers.new(f"the last line of {what}").encode("ascii") + b"\r\n")
        else:
            shutil.copyfile(source, destination)
        files[key] = str(destination)

    reference = Path(__file__).resolve().parents[1] / "engine" / "reference" / "files"
    for key, (name, part, line, *more) in OFFICE_SOURCES.items():
        source = reference / name
        if not markers.wanted:
            destination = target / name
            shutil.copyfile(source, destination)
        else:
            destination = target / f"{markers.new(f'the name of the file used as {key}')}{source.suffix}"
            secrets_typed[f"{key}Line"] = markers.new(f"a line of text in the file used as {key}")
            office_with_marker(source, destination, part, line, secrets_typed[f"{key}Line"], more[0] if more else None)
        if not markers.wanted:
            secrets_typed[f"{key}Line"] = line
        files[key] = str(destination)

    # Sign PDF: the certificates, and a file that carries a signature already.
    for key, (name, password, common_name, kind) in CERTIFICATES.items():
        if not markers.wanted:
            destination = target / name
            shutil.copyfile(reference / name, destination)
        else:
            common_name = markers.new(f"the name in the certificate used as {key}")
            password = markers.new(f"the password of the certificate used as {key}")
            destination = target / f"{markers.new(f'the name of the file used as {key}')}.p12"
            certificate_file(destination, common_name, password, kind)
        files[key] = str(destination)
        secrets_typed[f"{key}Password"] = password
        secrets_typed[f"{key}Signer"] = common_name
    if not markers.wanted:
        destination = target / SIGNED_BY_ANOTHER[0]
        shutil.copyfile(reference / SIGNED_BY_ANOTHER[0], destination)
        secrets_typed["earlierSigner"] = SIGNED_BY_ANOTHER[1]
    else:
        # The report with markers of its own, signed by somebody who is neither of the two above.
        what = "the file used as signedByAnother"
        destination = target / f"{markers.new(f'the name of {what}')}.pdf"
        secrets_typed["earlierSigner"] = markers.new("the name in the certificate of the earlier signer")
        unsigned = target / "unsigned.pdf"
        earlier = target / "earlier.p12"
        earlier_password = secrets.token_hex(8)
        pdf_with_markers(samples / "report.pdf", unsigned, markers, what)
        certificate_file(earlier, secrets_typed["earlierSigner"], earlier_password, "p256")
        signed_by_another(unsigned, destination, earlier, earlier_password)
        unsigned.unlink()
        earlier.unlink()
    files["signedByAnother"] = str(destination)

    # The book for EPUB to PDF: what it says of itself goes into the details of the PDF, and a line of it onto a page.
    if not markers.wanted:
        destination = target / BOOK
        shutil.copyfile(samples / BOOK, destination)
        secrets_typed["bookTitle"], secrets_typed["bookAuthor"], secrets_typed["bookLine"] = BOOK_SAYS
    else:
        destination = target / f"{markers.new('the name of the file used as book')}.epub"
        secrets_typed["bookTitle"], secrets_typed["bookAuthor"], secrets_typed["bookLine"] = book_with_markers(samples / BOOK, destination, markers, "the file used as book")
    files["book"] = str(destination)

    for index in range(SLOW_PICTURES):
        name = f"{markers.new(f'the name of large picture {index + 1}')}.png" if markers.wanted else f"large-picture-{index + 1}.png"
        slow_picture(target / name, index)
        files[f"slowPicture{index + 1}"] = str(target / name)

    print(json.dumps({"files": files, "secrets": secrets_typed, "markers": markers.known}))


if __name__ == "__main__":
    main()
