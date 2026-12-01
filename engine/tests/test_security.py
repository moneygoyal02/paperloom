"""Security tools: protect, unlock, permissions, sign, redact, compare."""

from __future__ import annotations

import base64

import pikepdf
import pymupdf
import pytest
from PIL import Image, ImageStat

from conftest import A4, open_checked, page_texts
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


def _validate_signature(path, certificate_pem, password: str | None = None):
    from pyhanko.keys import load_cert_from_pemder
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.validation import validate_pdf_signature
    from pyhanko_certvalidator import ValidationContext

    with open(path, "rb") as handle:
        reader = PdfFileReader(handle, strict=False)
        if password is not None:
            reader.decrypt(password)
        signatures = reader.embedded_signatures
        assert len(signatures) == 1
        context = ValidationContext(trust_roots=[load_cert_from_pemder(str(certificate_pem))])
        status = validate_pdf_signature(signatures[0], context)
        return status, signatures[0]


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

    protected = run.run("sign-pdf", [encrypted_pdf], {"certificatePassword": certificate["password"]}, passwords={0: "s3cret!"}, assets={"certificate": certificate["p12"]})
    with pytest.raises(pikepdf.PasswordError):
        pikepdf.open(protected.path)
    status, _ = _validate_signature(protected.path, certificate["pem"], password="s3cret!")
    assert status.intact and status.valid


def test_sign_rejects_bad_certificates(run, text_pdf, certificate, fake_pdf):
    wrong = run.fails("sign-pdf", [text_pdf], {"certificatePassword": "nope"}, assets={"certificate": certificate["p12"]})
    assert wrong.code == "INVALID_CERTIFICATE"
    assert run.fails("sign-pdf", [text_pdf], {"certificatePassword": "x"}, assets={"certificate": fake_pdf}).code == "INVALID_CERTIFICATE"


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


@pytest.fixture()
def revised_pdf(tmp_path, text_pdf):
    path = tmp_path / "report-v2.pdf"
    document = pymupdf.open(str(text_pdf))
    page = document[1]
    target = page.search_for("twelve percent")[0]
    page.add_redact_annot(target, fill=(1, 1, 1))
    page.apply_redactions()
    page.insert_text((target.x0, target.y1 - 2.5), "fifteen percent", fontsize=11)
    extra = document.new_page(width=A4[0], height=A4[1])
    extra.insert_text((72, 90), "Appendix added in version two", fontsize=14)
    document.save(str(path))
    document.close()
    return path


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
