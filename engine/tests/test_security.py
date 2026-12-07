"""Security tools: protect, unlock, permissions, sign, redact, compare."""

from __future__ import annotations

import base64
from pathlib import Path

import pikepdf
import pymupdf
import pytest
from PIL import Image, ImageStat

from conftest import A4, PROJECT_ROOT, RUST_ENGINE, open_checked, page_texts
from test_optimize import _expanded_bytes


def _normalized(page: pymupdf.Page, rect: pymupdf.Rect, pad: float = 2.0) -> dict[str, float]:
    return {
        "x": (rect.x0 - pad) / page.rect.width,
        "y": (rect.y0 - pad) / page.rect.height,
        "w": (rect.width + 2 * pad) / page.rect.width,
        "h": (rect.height + 2 * pad) / page.rect.height,
    }


# --------------------------------------------------------------------------- protect / unlock / permissions


def test_protect_encrypts_with_aes_256(run, text_pdf):
    result = run.run("protect-pdf", [text_pdf], {"password": "Tr0ub4dor&3"})
    with pytest.raises(pikepdf.PasswordError):
        pikepdf.open(result.path)
    with pikepdf.open(result.path, password="Tr0ub4dor&3") as pdf:
        assert pdf.encryption.R == 6 and pdf.encryption.bits == 256 and len(pdf.pages) == 3
    assert b"Alpha page" not in result.path.read_bytes() and b"Dana Whitfield" not in result.path.read_bytes()
    assert "Alpha page 2" in page_texts(result.path, "Tr0ub4dor&3")[1]
    assert result.stats["encryption"] == "AES-256"


def test_protect_with_separate_owner_password_and_restrictions(run, text_pdf):
    options = {"password": "open-me", "ownerPassword": "admin-only", "allowPrinting": "none", "allowCopying": False, "allowModifying": False, "encryption": "aes128"}
    result = run.run("protect-pdf", [text_pdf], options)
    with pikepdf.open(result.path, password="open-me") as pdf:
        assert pdf.encryption.R == 4 and pdf.user_password_matched and not pdf.owner_password_matched
        assert not pdf.allow.extract and not pdf.allow.print_lowres and not pdf.allow.print_highres and not pdf.allow.modify_other
        assert pdf.allow.accessibility
    with pikepdf.open(result.path, password="admin-only") as pdf:
        assert pdf.owner_password_matched
    assert result.stats["permissions"]["printing"] == "none" and result.stats["permissions"]["copying"] is False


def test_protect_password_rules(run, text_pdf, encrypted_pdf):
    assert run.fails("protect-pdf", [text_pdf], {"password": ""}).code == "INVALID_OPTIONS"
    unicode_result = run.run("protect-pdf", [text_pdf], {"password": "пароль-密码"})
    with pikepdf.open(unicode_result.path, password="пароль-密码") as pdf:
        assert len(pdf.pages) == 3
    assert run.fails("protect-pdf", [text_pdf], {"password": "пароль", "encryption": "aes128"}).code == "INVALID_OPTIONS"
    assert run.fails("protect-pdf", [encrypted_pdf], {"password": "new"}).code == "PASSWORD_REQUIRED"
    replaced = run.run("protect-pdf", [encrypted_pdf], {"password": "new-secret"}, passwords={0: "s3cret!"})
    with pytest.raises(pikepdf.PasswordError):
        pikepdf.open(replaced.path, password="s3cret!")
    pikepdf.open(replaced.path, password="new-secret").close()


def test_unlock_removes_the_password(run, encrypted_pdf):
    assert run.fails("unlock-pdf", [encrypted_pdf]).code == "PASSWORD_REQUIRED"
    assert run.fails("unlock-pdf", [encrypted_pdf], passwords={0: "guess"}).code == "WRONG_PASSWORD"
    result = run.run("unlock-pdf", [encrypted_pdf], passwords={0: "s3cret!"})
    with pikepdf.open(result.path) as pdf:
        assert not pdf.is_encrypted
    assert "Alpha page 3" in page_texts(result.path)[2]


def test_unlock_lifts_restrictions_and_skips_unprotected_files(run, restricted_pdf, text_pdf):
    with pikepdf.open(restricted_pdf) as pdf:
        assert pdf.is_encrypted and not pdf.allow.extract
    result = run.run("unlock-pdf", [restricted_pdf, text_pdf])
    assert [path.name for path in result.paths] == ["restricted-unlocked.pdf"]
    with pikepdf.open(result.path) as pdf:
        assert not pdf.is_encrypted and pdf.allow.extract
    assert any("report.pdf" in note for note in result.notes)
    assert run.fails("unlock-pdf", [text_pdf]).code == "NOTHING_TO_DO"


def test_change_permissions_without_an_open_password(run, text_pdf):
    options = {"ownerPassword": "Own3r-pass", "allowPrinting": "low", "allowCopying": False, "allowFormFilling": True}
    result = run.run("change-permissions", [text_pdf], options)
    with pikepdf.open(result.path) as pdf:  # opens without any password
        assert pdf.is_encrypted and not pdf.owner_password_matched
        assert pdf.allow.print_lowres and not pdf.allow.print_highres
        assert not pdf.allow.extract and not pdf.allow.modify_other and not pdf.allow.modify_annotation and pdf.allow.modify_form
    assert result.stats["permissions"] == {"printing": "low", "copying": False, "modifying": False, "annotating": False, "formFilling": True, "assembly": False, "accessibility": True}
    assert "Alpha page 1" in page_texts(result.path)[0]


def test_change_permissions_open_password_modes(run, text_pdf, encrypted_pdf):
    kept = run.run("change-permissions", [encrypted_pdf], {"ownerPassword": "Own3r", "allowCopying": True}, passwords={0: "s3cret!"})
    with pytest.raises(pikepdf.PasswordError):
        pikepdf.open(kept.path)
    with pikepdf.open(kept.path, password="s3cret!") as pdf:
        assert pdf.allow.extract and not pdf.allow.modify_other
    removed = run.run("change-permissions", [encrypted_pdf], {"ownerPassword": "Own3r", "openPassword": "remove"}, passwords={0: "s3cret!"})
    pikepdf.open(removed.path).close()
    added = run.run("change-permissions", [text_pdf], {"ownerPassword": "Own3r", "openPassword": "set", "userPassword": "reader"})
    with pytest.raises(pikepdf.PasswordError):
        pikepdf.open(added.path)
    assert run.fails("change-permissions", [text_pdf], {"ownerPassword": "same", "openPassword": "set", "userPassword": "same"}).code == "INVALID_OPTIONS"
    assert run.fails("change-permissions", [text_pdf], {"ownerPassword": ""}).code == "INVALID_OPTIONS"


# --------------------------------------------------------------------------- protection is kept by other tools


@pytest.mark.parametrize(
    "tool,options",
    [
        ("rotate-pdf", {"angle": 90}),
        ("add-page-numbers", {}),
        ("add-watermark", {"type": "text", "text": "COPY"}),
        ("remove-pages", {"pages": "1"}),
        ("split-pdf", {"mode": "each"}),
        ("crop-pdf", {"mode": "margins", "top": 10, "unit": "mm"}),
        ("add-text", {"elements": [{"type": "text", "page": 1, "x": 0.1, "y": 0.5, "text": "hello"}]}),
        ("remove-metadata", {}),
        ("optimize-pdf", {"linearize": True}),
    ],
)
def test_editing_a_protected_pdf_keeps_it_protected(run, encrypted_pdf, tool, options):
    result = run.run(tool, [encrypted_pdf], options, passwords={0: "s3cret!"})
    for path in result.paths:
        with pytest.raises(pikepdf.PasswordError):
            pikepdf.open(path)
        with pikepdf.open(path, password="s3cret!") as pdf:
            assert pdf.is_encrypted and pdf.encryption.R == 6 and len(pdf.pages) >= 1
    assert any("protected" in note for note in result.notes)


def test_editing_a_restricted_pdf_keeps_the_restrictions(run, restricted_pdf):
    result = run.run("add-page-numbers", [restricted_pdf])
    with pikepdf.open(result.path) as pdf:  # still opens without a password
        assert pdf.is_encrypted and not pdf.owner_password_matched
        assert not pdf.allow.extract and not pdf.allow.print_highres and not pdf.allow.modify_other
    assert "1" in page_texts(result.path)[0].split("\n")
    assert any("restrictions" in note for note in result.notes)


# --------------------------------------------------------------------------- sign


def test_sign_visually(run, text_pdf, signature_png):
    data_url = "data:image/png;base64," + base64.b64encode(signature_png.read_bytes()).decode("ascii")
    elements = [
        {"type": "image", "page": 3, "x": 0.5, "y": 0.8, "w": 0.3, "h": 0.085, "dataUrl": data_url},
        {"type": "text", "page": 3, "x": 0.5, "y": 0.9, "text": "Signed by Dana Whitfield", "fontSize": 10},
    ]
    result = run.run("sign-pdf", [text_pdf], {"elements": elements})
    document = open_checked(result.path)
    assert len(document[2].get_images()) == 1 and "Signed by Dana Whitfield" in document[2].get_text()
    assert result.stats["digitalSignature"] is None and any("electronic signature" in note for note in result.notes)
    document.close()
    assert run.fails("sign-pdf", [text_pdf], {}).code == "NOTHING_TO_DO"
    assert run.fails("sign-pdf", [text_pdf], {"elements": [{"type": "rect", "page": 1, "x": 0, "y": 0, "w": 0.1, "h": 0.1}]}).code == "INVALID_OPTIONS"


def _validate_signature(path, certificate_pem, password: str | None = None, expected: int = 1, which: int = -1, others=()):
    """Let pyHanko judge one signature of a file - the last one, unless another is asked for."""
    from pyhanko.keys import load_cert_from_pemder
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.validation import validate_pdf_signature
    from pyhanko_certvalidator import ValidationContext

    with open(path, "rb") as handle:
        reader = PdfFileReader(handle, strict=False)
        if reader.encrypted:
            reader.decrypt(password or "")
        signatures = reader.embedded_signatures
        assert len(signatures) == expected
        context = ValidationContext(trust_roots=[load_cert_from_pemder(str(certificate_pem))], other_certs=[load_cert_from_pemder(str(other)) for other in others])
        status = validate_pdf_signature(signatures[which], context)
        return status, signatures[which]


def test_sign_with_a_certificate_produces_a_valid_digital_signature(run, text_pdf, signature_png, certificate):
    data_url = "data:image/png;base64," + base64.b64encode(signature_png.read_bytes()).decode("ascii")
    options = {
        "elements": [{"type": "image", "page": 1, "x": 0.5, "y": 0.8, "w": 0.3, "h": 0.085, "dataUrl": data_url}],
        "certificatePassword": certificate["password"],
        "reason": "Approval",
        "location": "Oslo",
        "signerName": "Dana Whitfield",
    }
    result = run.run("sign-pdf", [text_pdf], options, assets={"certificate": certificate["p12"]})
    status, signature = _validate_signature(result.path, certificate["pem"])
    assert status.intact and status.valid and status.coverage.name == "ENTIRE_FILE"
    assert signature.sig_object["/Reason"] == "Approval" and signature.sig_object["/Location"] == "Oslo"
    assert "Paperloom Test Signer" in result.stats["digitalSignature"]["subject"]
    assert len(pymupdf.open(str(result.path))[0].get_images()) == 1

    tampered = result.path.with_name("tampered.pdf")
    data = bytearray(result.path.read_bytes())
    position = data.find(b"/Type/Page")
    data[position + 6] = ord("Q")
    tampered.write_bytes(bytes(data))
    broken, _ = _validate_signature(tampered, certificate["pem"])
    assert not broken.intact


def test_certificate_only_signature_with_lock_and_protected_input(run, text_pdf, encrypted_pdf, certificate):
    locked = run.run("sign-pdf", [text_pdf], {"certificatePassword": certificate["password"], "lockDocument": True}, assets={"certificate": certificate["p12"]})
    status, signature = _validate_signature(locked.path, certificate["pem"])
    assert status.intact and status.valid and "/Reference" in signature.sig_object
    assert locked.stats["digitalSignature"]["locked"] is True
    # The signature certifies the document, and says that nothing may change after it.
    from pyhanko.sign.fields import MDPPerm

    assert signature.docmdp_level == MDPPerm.NO_CHANGES and status.docmdp_ok
    assert status.coverage.name == "ENTIRE_FILE"

    protected = run.run("sign-pdf", [encrypted_pdf], {"certificatePassword": certificate["password"]}, passwords={0: "s3cret!"}, assets={"certificate": certificate["p12"]})
    with pytest.raises(pikepdf.PasswordError):
        pikepdf.open(protected.path)
    status, _ = _validate_signature(protected.path, certificate["pem"], password="s3cret!")
    assert status.intact and status.valid


def test_sign_rejects_bad_certificates(run, text_pdf, certificate, fake_pdf):
    wrong = run.fails("sign-pdf", [text_pdf], {"certificatePassword": "nope"}, assets={"certificate": certificate["p12"]})
    assert wrong.code == "INVALID_CERTIFICATE"
    assert run.fails("sign-pdf", [text_pdf], {"certificatePassword": "x"}, assets={"certificate": fake_pdf}).code == "INVALID_CERTIFICATE"


# What follows holds for the engine that signs on the visitor's device (local-engine/crates/sign).
# Today's server writes every file anew before it signs, which makes a signature the file
# already carries invalid, and it reads a certificate file with OpenSSL, which no longer opens
# the oldest ways of protecting one without being told to.
local_engine_only = pytest.mark.skipif(not RUST_ENGINE, reason="what only the engine on the visitor's device does")

REFERENCE_FILES = PROJECT_ROOT / "tests" / "engine" / "reference" / "files"
# The sample certificates of the engine check (scripts/make-signing-samples.py), with the
# passwords of their files: every kind of key that signs, and every way such a file is
# protected and written.
SIGNERS = {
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
}


def _certificates_of(name: str, folder: Path) -> list[Path]:
    """The certificates of a sample file as PEM files: the signer's first, then those of its issuers."""
    import warnings

    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.serialization import pkcs12

    password = SIGNERS[name]
    # The oldest protection is one OpenSSL only reads from the library when asked nicely; the
    # same key and certificate stand in signer.p12.
    source = "signer.p12" if name in ("signer-rc2.p12", "signer-rc2-128.p12") else name
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        _, leaf, others = pkcs12.load_key_and_certificates((REFERENCE_FILES / source).read_bytes(), SIGNERS[source].encode("utf-8") if SIGNERS[source] else None)
    assert password == SIGNERS[name]
    paths = []
    for index, found in enumerate([leaf, *others]):
        path = folder / f"{name}-{index}.pem"
        path.write_bytes(found.public_bytes(serialization.Encoding.PEM))
        paths.append(path)
    return paths


@local_engine_only
@pytest.mark.parametrize("name", sorted(SIGNERS))
def test_every_kind_of_certificate_file_signs(run, text_pdf, tmp_path, name):
    result = run.run("sign-pdf", [text_pdf], {"certificatePassword": SIGNERS[name], "now": "D:20261206205053+05'30'"}, assets={"certificate": REFERENCE_FILES / name})
    chain = _certificates_of(name, tmp_path)
    # The root is the last certificate of the file - or the only one, which then stands for itself.
    status, signature = _validate_signature(result.path, chain[-1], others=chain[1:-1])
    assert status.intact and status.valid and status.trusted
    assert status.coverage.name == "ENTIRE_FILE" and status.modification_level.name == "NONE"
    assert status.md_algorithm == "sha256"
    assert status.pkcs7_signature_mechanism == ("sha256_ecdsa" if name in ("signer-p256.p12", "signer-p384.p12") else "sha256_rsa")
    # The time the signature names is the time it was given, in universal time.
    assert status.signer_reported_dt.isoformat() == "2026-12-06T15:20:53+00:00"
    assert signature.sig_object["/M"] == "D:20261206205053+05'30'"
    subject = result.stats["digitalSignature"]["subject"]
    assert subject == status.signing_cert.subject.human_friendly
    assert result.stats["digitalSignature"]["certificateExpires"] == status.signing_cert["tbs_certificate"]["validity"]["not_after"].native.isoformat()
    assert any("expired" in note for note in result.notes) == (name == "signer-expired.p12")
    # The file itself is the one that came, with the signature after it.
    assert result.path.read_bytes().startswith(Path(text_pdf).read_bytes())
    open_checked(result.path).close()
    with pikepdf.open(result.path) as pdf:
        assert len(pdf.pages) == 3 and int(pdf.Root.AcroForm.SigFlags) == 3


@local_engine_only
def test_a_second_signature_leaves_the_first_one_valid(run, text_pdf, certificate, tmp_path):
    from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
    from pyhanko.sign import signers

    # Somebody else signs first, with another program and another key ...
    first = signers.SimpleSigner.load_pkcs12(str(REFERENCE_FILES / "signer-p256.p12"), passphrase=SIGNERS["signer-p256.p12"].encode())
    once = tmp_path / "signed-once.pdf"
    with open(text_pdf, "rb") as handle:
        writer = IncrementalPdfFileWriter(handle, strict=False)
        with open(once, "wb") as out:
            signers.sign_pdf(writer, signers.PdfSignatureMetadata(field_name="Signature1"), signer=first, output=out)
    # ... and then this tool, with a certificate alone.
    result = run.run("sign-pdf", [once], {"certificatePassword": certificate["password"]}, assets={"certificate": certificate["p12"]})
    assert result.path.read_bytes().startswith(once.read_bytes()), "the file that came stays, byte for byte"
    assert result.stats["digitalSignature"]["field"] == "Signature2"
    assert any("already carried 1 digital signature" in note for note in result.notes)
    status, signature = _validate_signature(result.path, certificate["pem"], expected=2)
    assert signature.field_name == "Signature2"
    assert status.intact and status.valid and status.coverage.name == "ENTIRE_FILE"
    # The first signature is what it was: intact, over the whole of what it signed, and what
    # came after it is no more than a signature may add.
    other = _certificates_of("signer-p256.p12", tmp_path)[0]
    earlier, _ = _validate_signature(result.path, other, expected=2, which=0)
    assert earlier.intact and earlier.valid and earlier.trusted
    assert earlier.coverage.name == "ENTIRE_REVISION" and earlier.modification_level.name in ("LTA_UPDATES", "FORM_FILLING")
    assert earlier.docmdp_ok

    # A third one, on top of the two.
    third = run.run("sign-pdf", [result.path], {"certificatePassword": SIGNERS["signer-p384.p12"]}, assets={"certificate": REFERENCE_FILES / "signer-p384.p12"})
    assert third.stats["digitalSignature"]["field"] == "Signature3"
    for index, pem in enumerate([other, certificate["pem"], _certificates_of("signer-p384.p12", tmp_path)[0]]):
        status, _ = _validate_signature(third.path, pem, expected=3, which=index)
        assert status.intact and status.valid, f"signature {index + 1}"


@local_engine_only
def test_what_would_break_an_earlier_signature_is_refused(run, certificate):
    options = {"certificatePassword": certificate["password"]}
    mark = [{"type": "text", "page": 1, "x": 0.1, "y": 0.8, "text": "Signed", "fontSize": 10}]
    certified = run.fails("sign-pdf", [REFERENCE_FILES / "certified-no-changes.pdf"], options, assets={"certificate": certificate["p12"]})
    assert certified.code == "UNSUPPORTED_FILE" and "allowed no further change" in certified.message
    again = run.fails("sign-pdf", [REFERENCE_FILES / "signed-by-another.pdf"], {**options, "lockDocument": True}, assets={"certificate": certificate["p12"]})
    assert again.code == "INVALID_OPTIONS" and "first signature" in again.message
    marked = run.fails("sign-pdf", [REFERENCE_FILES / "signed-by-another.pdf"], {**options, "elements": mark}, assets={"certificate": certificate["p12"]})
    assert marked.code == "INVALID_OPTIONS" and "signed digitally already" in marked.message
    # A certification that allows signatures takes one, and stays satisfied.
    allowed = run.run("sign-pdf", [REFERENCE_FILES / "certified-form-filling.pdf"], options, assets={"certificate": certificate["p12"]})
    status, _ = _validate_signature(allowed.path, certificate["pem"], expected=2)
    assert status.intact and status.valid
    # A mark alone is allowed, and the visitor is told what it does to the signature that was there.
    visible = run.run("sign-pdf", [REFERENCE_FILES / "signed-by-another.pdf"], {"elements": mark})
    assert visible.stats["digitalSignature"] is None
    assert any("will report that signature as invalid" in note for note in visible.notes)


@local_engine_only
@pytest.mark.parametrize("name", ["locked-by-mupdf.pdf", "locked-by-mupdf-aes128.pdf", "locked-by-ghostscript.pdf", "locked-by-libreoffice.pdf", "locked-and-signed.pdf", "restricted.pdf", "linearized.pdf", "form-kinds.pdf"])
def test_files_as_other_programs_write_them_are_signed(run, certificate, name):
    password = None if name in ("restricted.pdf", "linearized.pdf", "form-kinds.pdf") else "s3cret!"
    source = REFERENCE_FILES / name
    result = run.run("sign-pdf", [source], {"certificatePassword": certificate["password"]}, passwords={0: password} if password else None, assets={"certificate": certificate["p12"]})
    assert result.path.read_bytes().startswith(source.read_bytes())
    expected = 2 if name == "locked-and-signed.pdf" else 1
    status, _ = _validate_signature(result.path, certificate["pem"], password=password, expected=expected)
    assert status.intact and status.valid and status.coverage.name == "ENTIRE_FILE"
    with pikepdf.open(source, password=password or "") as before, pikepdf.open(result.path, password=password or "") as after:
        # Protected as it was, by the same means; and nothing a reader would count as a fault.
        assert after.is_encrypted == before.is_encrypted
        if before.is_encrypted:
            assert (after.encryption.R, after.encryption.bits) == (before.encryption.R, before.encryption.bits)
        assert len(after.pages) == len(before.pages)
        assert not after.check_pdf_syntax()
    if password:
        with pytest.raises(pikepdf.PasswordError):
            pikepdf.open(result.path)


@local_engine_only
def test_certificates_that_cannot_be_used_say_why(run, text_pdf):
    def refusal(name: str, password: str):
        return run.fails("sign-pdf", [text_pdf], {"certificatePassword": password}, assets={"certificate": REFERENCE_FILES / name})

    for name, password, reason in [
        ("signer.p12", "nope", "wrong-password"),
        ("signer.p12", "", "password-required"),
        ("certificate-without-key.p12", "p12-PASSWORD-7f3a", "no-key"),
        ("signer-ed25519.p12", "ed-pass", "unsupported-key"),
        ("signer-p521.p12", "p521-pass", "unsupported-key"),
        ("report.pdf", "x", "not-pkcs12"),
    ]:
        failure = refusal(name, password)
        assert failure.code == "INVALID_CERTIFICATE" and failure.detail["reason"] == reason, name
        assert name in failure.message and (len(password) < 2 or password not in failure.message), name


# --------------------------------------------------------------------------- redact


def test_search_finds_sensitive_data_for_review(run, sensitive_pdf):
    found = run.inspect("search", sensitive_pdf, {"patterns": ["email", "phone", "card", "ssn"], "terms": ["dana whitfield"]})
    by_kind: dict[str, list[str]] = {}
    for match in found["matches"]:
        by_kind.setdefault(match["kind"], []).append(match["text"])
        assert all(0 <= value <= 1 for value in match["rect"])
    assert by_kind["email"] == ["dana.whitfield@example.com"]
    assert by_kind["phone"] == ["+1 415-555-0134"]
    assert by_kind["card"] == ["4111 1111 1111 1111"], "the number that fails the Luhn check is not a card"
    assert by_kind["ssn"] == ["123-45-6789"]
    assert len(by_kind["text"]) == 1  # the name (the e-mail address has a dot instead of a space)
    assert run.inspect("search", sensitive_pdf, {"terms": ["123-45-6789"]})["matches"], "phrases starting with digits and hyphens are found"


def test_redaction_removes_content_from_the_file(run, sensitive_pdf):
    source = pymupdf.open(str(sensitive_pdf))
    page = source[0]
    name_line = page.search_for("Name: Dana Whitfield")[0]
    image_box = page.get_image_rects(page.get_images()[0][0])[0]
    left_half = pymupdf.Rect(image_box.x0, image_box.y0, image_box.x0 + image_box.width / 2, image_box.y1)
    elements = [{"type": "redact", "page": 1, **_normalized(page, name_line)}, {"type": "redact", "page": 1, **_normalized(page, left_half, pad=0)}]
    source.close()

    result = run.run("redact-pdf", [sensitive_pdf], {"elements": elements, "patterns": ["email", "phone", "card", "ssn"]})
    document = open_checked(result.path)
    page = document[0]
    text = page.get_text()
    for secret in ("Dana Whitfield", "dana.whitfield", "example.com", "415-555-0134", "4111 1111", "123-45-6789"):
        assert secret not in text
    assert "Order total: 1,280.00" in text and "Not a card: 1234 5678 9012 3456" in text and "CONFIDENTIAL" in text
    expanded = _expanded_bytes(result.path)
    for secret in (b"Whitfield", b"whitfield", b"555-0134", b"123-45-6789", b"CRM export"):
        assert secret not in expanded, f"{secret!r} is still stored in the file"
    black = [drawing for drawing in page.get_drawings() if drawing.get("fill") == (0.0, 0.0, 0.0)]
    assert len(black) == 6

    # Image pixels under the box are destroyed in the stored image, not merely covered.
    stored = document.extract_image(page.get_images()[0][0])
    import io

    with Image.open(io.BytesIO(stored["image"])) as picture:
        gray = picture.convert("L")
        left = ImageStat.Stat(gray.crop((10, 10, gray.width // 2 - 10, gray.height - 10)))
        right = ImageStat.Stat(gray.crop((gray.width // 2 + 10, 10, gray.width - 10, gray.height - 10)))
        assert left.stddev[0] < 2 and right.stddev[0] > 20
    assert not document.metadata.get("author") and not document.metadata.get("title")
    assert result.stats["redactions"] == 6 and result.stats["metadataRemoved"] is True
    document.close()


def test_redaction_by_search_terms_is_case_insensitive(run, sensitive_pdf):
    result = run.run("redact-pdf", [sensitive_pdf], {"terms": ["DANA WHITFIELD", "confidential"], "color": "#ffffff", "removeMetadata": False})
    text = page_texts(result.path)[0]
    assert "Dana Whitfield" not in text and "CONFIDENTIAL" not in text
    assert "Name:" in text and "dana.whitfield@example.com" in text  # only what was asked for is removed
    document = open_checked(result.path)
    assert document.metadata["author"] == "CRM export"
    document.close()


def test_redaction_on_scans_and_rotated_pages(run, scanned_pdf, rotated_pdf):
    box = {"type": "redact", "page": 1, "x": 0.1, "y": 0.08, "w": 0.5, "h": 0.06}
    scanned = open_checked(run.run("redact-pdf", [scanned_pdf], {"elements": [box]}).path)
    width, height = scanned[0].rect.width, scanned[0].rect.height
    covered = scanned[0].get_pixmap(dpi=72, clip=pymupdf.Rect(0.12 * width, 0.09 * height, 0.58 * width, 0.13 * height), colorspace=pymupdf.csGRAY)
    assert max(covered.samples) < 30, "the scanned heading is blacked out"
    scanned.close()

    elements = [{**box, "page": number} for number in range(1, 5)]
    rotated = open_checked(run.run("redact-pdf", [rotated_pdf], {"elements": elements}).path)
    for index, angle in enumerate((0, 90, 180, 270)):
        text = rotated[index].get_text()
        assert f"Rotation {angle}" not in text and "Quarterly revenue" in text
    rotated.close()


def test_redaction_validation(run, sensitive_pdf, text_pdf):
    assert run.fails("redact-pdf", [sensitive_pdf], {}).code == "NOTHING_TO_DO"
    assert run.fails("redact-pdf", [text_pdf], {"patterns": ["email"]}).code == "NOTHING_TO_DO"
    assert run.fails("redact-pdf", [text_pdf], {"patterns": ["passport"]}).code == "INVALID_OPTIONS"


# --------------------------------------------------------------------------- compare


def test_compare_reports_text_changes(run, text_pdf, revised_pdf):
    result = run.run("compare-pdf", [text_pdf, revised_pdf], {"mode": "text"})
    stats = result.stats
    assert stats["identical"] is False
    assert stats["totals"]["changed"] >= 1 and stats["totals"]["added"] >= 1
    changed = next(change for change in stats["changes"] if change["type"] == "changed")
    assert "twelve" in changed["oldText"] and "fifteen" in changed["newText"] and changed["oldPage"] == 2 and changed["newPage"] == 2
    added = [change for change in stats["changes"] if change["type"] == "added"]
    assert any("Appendix added in version two" in change["newText"] and change["newPage"] == 4 for change in added)
    assert stats["pagesChangedOld"] == [2] and stats["pagesChangedNew"] == [2, 4]

    report = open_checked(result.path)
    assert report.page_count == 5  # summary + four side-by-side spreads
    assert "Comparison report" in report[0].get_text() and "report-v2.pdf" in report[0].get_text()
    spread = report[2]
    assert "Old - page 2" in spread.get_text() and "New - page 2" in spread.get_text() and "fifteen percent" in spread.get_text()
    assert spread.rect.width > 2 * A4[0]
    assert "no page 4" in report[4].get_text()
    report.close()


def test_compare_identical_documents(run, text_pdf):
    result = run.run("compare-pdf", [text_pdf, text_pdf])
    assert result.stats["identical"] is True and result.stats["changes"] == []
    assert "No text differences were found." in open_checked(result.path)[0].get_text()


def test_compare_overlay_mode_works_on_scans(run, scanned_pdf, text_pdf, revised_pdf):
    assert run.fails("compare-pdf", [scanned_pdf, scanned_pdf], {"mode": "text"}).code == "NO_TEXT"
    same = run.run("compare-pdf", [scanned_pdf, scanned_pdf], {"mode": "overlay"})
    assert same.stats["identical"] is True
    different = run.run("compare-pdf", [text_pdf, revised_pdf], {"mode": "overlay"})
    assert [entry["page"] for entry in different.stats["pagesWithDifferences"]] == [2, 4]
    report = open_checked(different.path)
    overlay = report[2].get_pixmap(dpi=50)
    picture = Image.frombytes("RGB", (overlay.width, overlay.height), overlay.samples)
    pixels = [picture.getpixel((x, y)) for y in range(picture.height) for x in range(picture.width)]
    reds = sum(1 for red, green, blue in pixels if red > 200 and green < 110 and blue < 110)
    greens = sum(1 for red, green, blue in pixels if green > 140 and red < 90 and blue < 130)
    assert reds > 5 and greens > 5, "removed text is red and added text is green"
    report.close()


def test_compare_validation(run, text_pdf, encrypted_pdf):
    assert run.fails("compare-pdf", [text_pdf]).code == "INVALID_OPTIONS"
    assert run.fails("compare-pdf", [text_pdf, encrypted_pdf]).code == "PASSWORD_REQUIRED"
