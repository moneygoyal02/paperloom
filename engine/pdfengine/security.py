"""Security tools: protect, unlock, permissions, sign, redact, compare."""

from __future__ import annotations

import difflib
import io
import re
from datetime import datetime, timezone
from typing import Any

import pikepdf
import pymupdf
from PIL import Image

from .core import (
    SEARCH_FLAGS,
    EngineError,
    InputFile,
    Job,
    draw_text_line,
    font_candidates,
    make_upright,
    open_pdf,
    opt_bool,
    opt_str,
    parse_color,
    plural,
    reading_flags,
    save_pdf,
    text_width,
)
from .edit import TOOL_ELEMENT_TYPES, apply_elements, apply_removals, element_rect, group_by_page
from .qpdfio import open_qpdf

# --------------------------------------------------------------------------- encryption


def _permissions(options: dict, *, default: bool) -> pikepdf.Permissions:
    printing = opt_str(options, "allowPrinting", "high" if default else "none", ["high", "low", "none"])
    return pikepdf.Permissions(
        accessibility=opt_bool(options, "allowAccessibility", True),
        extract=opt_bool(options, "allowCopying", default),
        modify_annotation=opt_bool(options, "allowAnnotating", default),
        modify_assembly=opt_bool(options, "allowAssembly", default),
        modify_form=opt_bool(options, "allowFormFilling", default),
        modify_other=opt_bool(options, "allowModifying", default),
        print_lowres=printing != "none",
        print_highres=printing == "high",
    )


def _describe_permissions(allow: pikepdf.Permissions) -> dict[str, Any]:
    return {
        "printing": "high" if allow.print_highres else ("low" if allow.print_lowres else "none"),
        "copying": bool(allow.extract),
        "modifying": bool(allow.modify_other),
        "annotating": bool(allow.modify_annotation),
        "formFilling": bool(allow.modify_form),
        "assembly": bool(allow.modify_assembly),
        "accessibility": bool(allow.accessibility),
    }


def _encryption(user: str, owner: str, algorithm: str, allow: pikepdf.Permissions) -> pikepdf.Encryption:
    if algorithm == "aes128":
        for label, value in (("open", user), ("permissions", owner)):
            try:
                value.encode("latin-1")
            except UnicodeEncodeError:
                raise EngineError("INVALID_OPTIONS", f"The {label} password contains characters that AES-128 cannot store. Choose AES-256 instead.") from None
        return pikepdf.Encryption(user=user, owner=owner, R=4, aes=True, allow=allow)
    return pikepdf.Encryption(user=user, owner=owner, R=6, aes=True, allow=allow)


def _check_password(value: str, label: str) -> str:
    if not value:
        raise EngineError("INVALID_OPTIONS", f"Enter {label}.")
    if len(value) > 127:
        raise EngineError("INVALID_OPTIONS", f"{label.capitalize()} can be at most 127 characters long.")
    return value


def protect_pdf(job: Job) -> None:
    options = job.options
    user_password = _check_password(opt_str(options, "password", "", max_length=200), "a password")
    owner_password = opt_str(options, "ownerPassword", "", max_length=200) or user_password
    algorithm = opt_str(options, "encryption", "aes256", ["aes256", "aes128"])
    restricted = owner_password != user_password
    allow = _permissions(options, default=True) if restricted else _permissions({}, default=True)
    encryption = _encryption(user_password, owner_password, algorithm, allow)
    sources = job.main_inputs()

    for position, source in enumerate(sources):
        output = job.out_path(f"{source.stem}-protected.pdf")
        with open_qpdf(source) as pdf:
            page_count = len(pdf.pages)
            pdf.save(output, encryption=encryption)
        try:
            pikepdf.open(output).close()
        except pikepdf.PasswordError:
            pass
        else:
            output.unlink(missing_ok=True)
            raise EngineError("INTERNAL", f"“{source.name}” could not be encrypted.")
        job.add_output(output, pages=page_count)
        job.progress(0.98 * (position + 1) / len(sources), f"Protected {position + 1} of {len(sources)} files")
    job.stats.update(files=len(sources), encryption="AES-256" if algorithm == "aes256" else "AES-128", permissions=_describe_permissions(allow))


def unlock_pdf(job: Job) -> None:
    sources = job.main_inputs()
    unlocked = 0
    plain: list[str] = []
    for position, source in enumerate(sources):
        with open_qpdf(source) as pdf:
            if not pdf.is_encrypted:
                plain.append(source.name)
                continue
            had_open_password = bool(source.password) and not pdf.user_password_matched or bool(source.password)
            output = job.out_path(f"{source.stem}-unlocked.pdf")
            pdf.save(output)
            page_count = len(pdf.pages)
        with pikepdf.open(output) as check:
            if check.is_encrypted:
                raise EngineError("INTERNAL", f"“{source.name}” could not be unlocked.")
        unlocked += 1
        job.add_output(output, pages=page_count, hadOpenPassword=bool(had_open_password))
        job.progress(0.98 * (position + 1) / len(sources), f"Unlocked {position + 1} of {len(sources)} files")
    if unlocked == 0:
        raise EngineError(
            "NOTHING_TO_DO",
            ("This PDF is" if len(sources) == 1 else "These PDFs are") + " not password protected, so there is nothing to unlock.",
        )
    if plain:
        job.note("Not protected, so left out of the result: " + ", ".join(plain[:10]))
    job.stats.update(files=unlocked)


def change_permissions(job: Job) -> None:
    options = job.options
    owner_password = _check_password(opt_str(options, "ownerPassword", "", max_length=200), "a permissions password")
    open_mode = opt_str(options, "openPassword", "keep", ["keep", "set", "remove"])
    new_open_password = opt_str(options, "userPassword", "", max_length=200)
    algorithm = opt_str(options, "encryption", "aes256", ["aes256", "aes128"])
    allow = _permissions(options, default=False)
    sources = job.main_inputs()

    for position, source in enumerate(sources):
        with open_qpdf(source) as pdf:
            if open_mode == "set":
                user_password = _check_password(new_open_password, "the new open password")
            elif open_mode == "keep" and pdf.is_encrypted and source.password and pdf.user_password_matched:
                user_password = source.password
            else:
                user_password = ""
            if user_password and user_password == owner_password:
                raise EngineError(
                    "INVALID_OPTIONS",
                    "The permissions password must be different from the open password. Otherwise anyone who can open the file can also lift the restrictions.",
                )
            output = job.out_path(f"{source.stem}-permissions.pdf")
            page_count = len(pdf.pages)
            pdf.save(output, encryption=_encryption(user_password, owner_password, algorithm, allow))
        with pikepdf.open(output, password=owner_password) as check:
            applied = _describe_permissions(check.allow)
        job.add_output(output, pages=page_count, opensWithPassword=bool(user_password))
        job.stats.update(permissions=applied, opensWithPassword=bool(user_password))
        job.progress(0.98 * (position + 1) / len(sources), f"Updated {position + 1} of {len(sources)} files")
    job.stats.update(files=len(sources), encryption="AES-256" if algorithm == "aes256" else "AES-128")
    job.note("Restrictions are enforced by PDF readers that respect the standard. They discourage, but cannot technically prevent, copying by non-compliant software.")


# --------------------------------------------------------------------------- signing


def _digitally_sign(job: Job, staged_path: Any, output_path: Any, certificate: InputFile, open_password: str) -> dict[str, Any]:
    from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
    from pyhanko.sign import fields, signers

    passphrase = opt_str(job.options, "certificatePassword", "", max_length=200)
    try:
        signer = signers.SimpleSigner.load_pkcs12(str(certificate.path), passphrase=passphrase.encode("utf-8") if passphrase else None)
    except Exception:
        signer = None
    if signer is None:
        raise EngineError(
            "INVALID_CERTIFICATE",
            "The certificate could not be opened. Check that it is a PKCS#12 (.p12 / .pfx) file and that its password is correct.",
        )
    certificate_object = signer.signing_cert
    subject = certificate_object.subject.human_friendly
    now = datetime.now(timezone.utc)
    not_after = certificate_object["tbs_certificate"]["validity"]["not_after"].native
    if not_after < now:
        job.note("The signing certificate has expired; readers will flag the signature.")

    lock = opt_bool(job.options, "lockDocument", False)
    with open(staged_path, "rb") as handle:
        writer = IncrementalPdfFileWriter(handle, strict=False)
        if writer.prev.encrypted:
            writer.encrypt(open_password)
        existing = {name for name, _, _ in fields.enumerate_sig_fields(writer.prev)}
        field_name = "Signature1"
        counter = 1
        while field_name in existing:
            counter += 1
            field_name = f"Signature{counter}"
        metadata = signers.PdfSignatureMetadata(
            field_name=field_name,
            reason=opt_str(job.options, "reason", "", max_length=200) or None,
            location=opt_str(job.options, "location", "", max_length=200) or None,
            name=opt_str(job.options, "signerName", "", max_length=120) or None,
            certify=lock,
            docmdp_permissions=fields.MDPPerm.NO_CHANGES if lock else None,
        )
        with open(output_path, "wb") as target:
            signers.sign_pdf(writer, metadata, signer=signer, output=target)
    return {"subject": subject, "field": field_name, "locked": lock, "certificateExpires": not_after.isoformat()}


def sign_pdf(job: Job) -> None:
    source = job.single_input()
    certificate = job.asset("certificate")
    elements = job.options.get("elements") or []
    if not elements and certificate is None:
        raise EngineError("NOTHING_TO_DO", "Place your signature on a page, or add a digital certificate, before signing.")

    document = open_pdf(source)
    counts = apply_elements(job, document, elements, TOOL_ELEMENT_TYPES["sign-pdf"], progress_end=0.6) if elements else {}
    output = job.out_path(f"{source.stem}-signed.pdf")
    page_count = document.page_count

    if certificate is None:
        job.progress(0.8, "Writing the signed PDF")
        job.save_pdf(document, output, source)
        document.close()
        job.stats.update(pages=page_count, elements=counts, digitalSignature=None)
        job.note("This is an electronic signature (a visible mark). Add a certificate to also apply a cryptographic digital signature.")
    else:
        staged = job.scratch("sign") / "staged.pdf"
        # Object streams are avoided so the incremental signature revision stays widely compatible.
        protection = job.save_pdf(document, staged, source, use_objstms=0)
        document.close()
        job.progress(0.75, "Applying the digital signature")
        details = _digitally_sign(job, staged, output, certificate, protection.user_password if protection is not None else "")
        staged.unlink(missing_ok=True)
        job.stats.update(pages=page_count, elements=counts, digitalSignature=details)
        job.note("The document carries a cryptographic signature. Any later change to the file will invalidate it.")
    job.add_output(output, pages=page_count)


# --------------------------------------------------------------------------- search and redaction

PATTERNS: dict[str, re.Pattern[str]] = {
    "email": re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}"),
    # Three shapes: (optional +country) area / exchange / number, +country with two or three groups, or +digits.
    # The guards stop a match from starting or ending inside a longer run of digit groups (card numbers, IBANs).
    "phone": re.compile(
        r"(?<![\w+])(?<!\d[\s.\-])(?:\+\d{1,3}[\s.\-]?)?(?:\(\d{2,5}\)[\s.\-]?|\d{2,5}[\s.\-])\d{3,4}[\s.\-]\d{3,4}(?![\s.\-]?\d)"
        r"|(?<![\w+])\+\d{1,3}[\s.\-]?\d{2,5}[\s.\-]\d{3,8}(?:[\s.\-]\d{2,5})?(?![\s.\-]?\d)"
        r"|(?<![\w+])\+\d{8,15}(?!\d)"
    ),
    "card": re.compile(r"(?<!\d)(?:\d[ \-]?){12,18}\d(?!\d)"),
    "ssn": re.compile(r"(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)"),
    "date": re.compile(r"(?<!\d)(?:\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}|\d{4}-\d{2}-\d{2})(?!\d)"),
    "url": re.compile(r"(?:https?://|www\.)[^\s<>\"']+"),
    "iban": re.compile(r"(?<![A-Z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?(?![A-Z0-9])"),
}


def _luhn_valid(text: str) -> bool:
    digits = [int(character) for character in text if character.isdigit()]
    if not 13 <= len(digits) <= 19:
        return False
    total = 0
    for position, digit in enumerate(reversed(digits)):
        if position % 2 == 1:
            digit *= 2
            if digit > 9:
                digit -= 9
        total += digit
    return total % 10 == 0


def _spread_ligature_boxes(characters: list[tuple[str, tuple[float, float, float, float]]]) -> list[tuple[str, tuple[float, float, float, float]]]:
    """Give every letter of an expanded ligature the box of the whole glyph.

    MuPDF expands "ffi" into three letters: the first carries the box of the glyph, the
    others an empty box at its right edge. A match that begins inside the ligature ("ice"
    in "office") would then not cover the glyph, and redaction would leave it on the page.
    """
    spread: list[tuple[str, tuple[float, float, float, float]]] = []
    glyph_box: tuple[float, float, float, float] | None = None
    for character, bbox in characters:
        empty = bbox[2] - bbox[0] <= 0.01
        if glyph_box is not None and empty and abs(bbox[0] - glyph_box[2]) <= 0.01 and not character.isspace():
            spread.append((character, glyph_box))
        else:
            spread.append((character, bbox))
            glyph_box = None if character.isspace() else bbox
    return spread


def _line_characters(page: pymupdf.Page) -> list[list[tuple[str, tuple[float, float, float, float]]]]:
    """Characters with their boxes, one list per text line."""
    lines: list[list[tuple[str, tuple[float, float, float, float]]]] = []
    raw = page.get_text("rawdict", flags=reading_flags(pymupdf.TEXTFLAGS_RAWDICT & ~pymupdf.TEXT_PRESERVE_IMAGES))
    for block in raw.get("blocks", []):
        for line in block.get("lines", []):
            characters = [(char.get("c", ""), tuple(char.get("bbox", (0, 0, 0, 0)))) for span in line.get("spans", []) for char in span.get("chars", [])]
            if characters:
                lines.append(_spread_ligature_boxes(characters))
    return lines


def find_matches(page: pymupdf.Page, terms: list[str], patterns: list[str]) -> list[dict[str, Any]]:
    """Locate phrases and sensitive-data patterns on a page (coordinates as displayed)."""
    matches: list[dict[str, Any]] = []
    searches: list[tuple[str, re.Pattern[str]]] = []
    for term in terms:
        phrase = term.strip()[:200]
        if len(phrase) < 2:
            continue
        searches.append(("text", re.compile(r"\s+".join(re.escape(part) for part in phrase.split()), re.IGNORECASE)))
        # MuPDF's own search also finds phrases that continue on the next line.
        for rect in page.search_for(phrase, flags=SEARCH_FLAGS):
            matches.append({"rect": pymupdf.Rect(rect), "text": phrase, "kind": "text"})
    searches += [(name, PATTERNS[name]) for name in patterns if name in PATTERNS]
    if not searches:
        return matches

    def covered(rect: pymupdf.Rect) -> bool:
        return any(existing["rect"].contains(rect + (0.5, 0.5, -0.5, -0.5)) for existing in matches)

    for characters in _line_characters(page):
        text = "".join(character for character, _ in characters)
        for name, pattern in searches:
            for found in pattern.finditer(text):
                if name == "card" and not _luhn_valid(found.group(0)):
                    continue
                boxes = [bbox for character, bbox in characters[found.start():found.end()] if not character.isspace()]
                if not boxes:
                    continue
                rect = pymupdf.Rect(min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))
                if name == "text" and covered(rect):
                    continue
                matches.append({"rect": rect, "text": found.group(0), "kind": name})
    return matches


def redact_pdf(job: Job) -> None:
    source = job.single_input()
    options = job.options
    document = open_pdf(source)
    page_count = document.page_count
    fill = parse_color(options.get("color"), (0.0, 0.0, 0.0)) or (0.0, 0.0, 0.0)
    strict_graphics = opt_bool(options, "strictGraphics", False)
    terms = [str(term) for term in (options.get("terms") or []) if str(term).strip()][:100]
    patterns = [str(name) for name in (options.get("patterns") or [])]
    unknown = [name for name in patterns if name not in PATTERNS]
    if unknown:
        raise EngineError("INVALID_OPTIONS", f"Unknown pattern “{unknown[0]}”.")
    grouped = group_by_page(options.get("elements") or [], page_count, TOOL_ELEMENT_TYPES["redact-pdf"])
    if not grouped and not terms and not patterns:
        raise EngineError("NOTHING_TO_DO", "Mark at least one area or search term to redact.")

    applied = 0
    pages_touched = 0
    for page_index in range(page_count):
        boxes = grouped.get(page_index, [])
        if not boxes and not terms and not patterns:
            continue
        page = document[page_index]
        make_upright(page)
        rectangles = [(element_rect(page, element), parse_color(element.get("color"), fill)) for element in boxes]
        for match in find_matches(page, terms, patterns):
            rectangles.append((match["rect"] + (-0.6, -0.6, 0.6, 0.6), fill))
        removed = apply_removals(page, rectangles, strict_graphics=strict_graphics)
        if removed:
            applied += removed
            pages_touched += 1
        if page_index % 10 == 0:
            job.progress(0.8 * (page_index + 1) / page_count, f"Redacting page {page_index + 1} of {page_count}")

    if applied == 0:
        document.close()
        raise EngineError("NOTHING_TO_DO", "Nothing matched the search, so nothing was redacted.")

    leftovers = 0
    if terms or patterns:
        for page in document:
            leftovers += len(find_matches(page, terms, patterns))
    if leftovers:
        document.close()
        raise EngineError("INTERNAL", "Some matches could not be removed safely, so no file was produced.")

    remove_metadata = opt_bool(options, "removeMetadata", True)
    if remove_metadata:
        document.set_metadata({})
        document.del_xml_metadata()
    output = job.out_path(f"{source.stem}-redacted.pdf")
    job.progress(0.9, "Writing the redacted PDF")
    # Garbage collection physically drops the removed objects from the file.
    job.save_pdf(document, output, source, garbage=4)
    document.close()
    job.stats.update(pages=page_count, redactions=applied, pagesAffected=pages_touched, metadataRemoved=remove_metadata)
    job.note("Redacted text and image areas were deleted from the file, not just covered. Review the result before sharing it.")
    job.add_output(output, pages=page_count)


# --------------------------------------------------------------------------- compare

REMOVED_COLOR = (0.93, 0.26, 0.26)
ADDED_COLOR = (0.13, 0.66, 0.36)
MAX_COMPARE_PAGES = 500
MAX_CHANGE_ENTRIES = 400


def _document_lines(document: pymupdf.Document) -> list[dict[str, Any]]:
    """Every text line with its words and boxes, in reading order."""
    lines: list[dict[str, Any]] = []
    for page in document:
        make_upright(page)
        current_key: tuple[int, int] | None = None
        for word in page.get_text("words", sort=True, flags=reading_flags(pymupdf.TEXTFLAGS_WORDS)):
            key = (word[5], word[6])
            if key != current_key:
                lines.append({"page": page.number, "words": []})
                current_key = key
            lines[-1]["words"].append((pymupdf.Rect(word[:4]), word[4]))
    for line in lines:
        line["text"] = " ".join(text for _, text in line["words"])
    return lines


def _mark(document: pymupdf.Document, page_index: int, rect: pymupdf.Rect, color: tuple[float, float, float]) -> None:
    document[page_index].draw_rect(rect + (-1, -1, 1, 1), color=None, fill=color, fill_opacity=0.32, overlay=True)


def _clip(text: str, limit: int = 220) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _text_differences(job: Job, old: pymupdf.Document, new: pymupdf.Document) -> tuple[list[dict[str, Any]], dict[str, int], set[int], set[int]]:
    old_lines = _document_lines(old)
    new_lines = _document_lines(new)
    job.progress(0.3, "Comparing text")
    matcher = difflib.SequenceMatcher(None, [line["text"] for line in old_lines], [line["text"] for line in new_lines], autojunk=False)
    changes: list[dict[str, Any]] = []
    totals = {"added": 0, "removed": 0, "changed": 0}
    old_pages: set[int] = set()
    new_pages: set[int] = set()

    def record(kind: str, old_page: int | None, new_page: int | None, old_text: str, new_text: str) -> None:
        totals[kind] += 1
        if len(changes) < MAX_CHANGE_ENTRIES:
            changes.append(
                {
                    "type": kind,
                    "oldPage": None if old_page is None else old_page + 1,
                    "newPage": None if new_page is None else new_page + 1,
                    "oldText": _clip(old_text),
                    "newText": _clip(new_text),
                }
            )

    for tag, old_start, old_end, new_start, new_end in matcher.get_opcodes():
        if tag == "equal":
            continue
        if tag == "delete":
            for line in old_lines[old_start:old_end]:
                for rect, _ in line["words"]:
                    _mark(old, line["page"], rect, REMOVED_COLOR)
                old_pages.add(line["page"])
                record("removed", line["page"], None, line["text"], "")
        elif tag == "insert":
            for line in new_lines[new_start:new_end]:
                for rect, _ in line["words"]:
                    _mark(new, line["page"], rect, ADDED_COLOR)
                new_pages.add(line["page"])
                record("added", None, line["page"], "", line["text"])
        else:
            old_words = [(line["page"], rect, text) for line in old_lines[old_start:old_end] for rect, text in line["words"]]
            new_words = [(line["page"], rect, text) for line in new_lines[new_start:new_end] for rect, text in line["words"]]
            inner = difflib.SequenceMatcher(None, [word[2] for word in old_words], [word[2] for word in new_words], autojunk=False)
            for inner_tag, a_start, a_end, b_start, b_end in inner.get_opcodes():
                if inner_tag == "equal":
                    continue
                for page_index, rect, _ in old_words[a_start:a_end]:
                    _mark(old, page_index, rect, REMOVED_COLOR)
                    old_pages.add(page_index)
                for page_index, rect, _ in new_words[b_start:b_end]:
                    _mark(new, page_index, rect, ADDED_COLOR)
                    new_pages.add(page_index)
                old_text = " ".join(word[2] for word in old_words[a_start:a_end])
                new_text = " ".join(word[2] for word in new_words[b_start:b_end])
                old_page = old_words[a_start][0] if a_end > a_start else None
                new_page = new_words[b_start][0] if b_end > b_start else None
                kind = "changed" if old_text and new_text else ("removed" if old_text else "added")
                record(kind, old_page, new_page, old_text, new_text)
    return changes, totals, old_pages, new_pages


def _overlay_image(old_page: pymupdf.Page | None, new_page: pymupdf.Page | None, dpi: int = 110) -> tuple[bytes, float, tuple[float, float]]:
    """Blend two pages: shared content grey, old-only red, new-only green. Returns PNG, changed share, size in points."""
    import numpy

    reference = new_page or old_page
    assert reference is not None
    width_pt, height_pt = reference.rect.width, reference.rect.height
    size = (max(1, int(width_pt * dpi / 72)), max(1, int(height_pt * dpi / 72)))

    def render(page: pymupdf.Page | None) -> Any:
        if page is None:
            return numpy.full((size[1], size[0]), 255, dtype=numpy.int16)
        pixmap = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csGRAY, alpha=False)
        image = Image.frombytes("L", (pixmap.width, pixmap.height), pixmap.samples)
        if image.size != size:
            canvas = Image.new("L", size, 255)
            canvas.paste(image, (0, 0))
            image = canvas
        return numpy.asarray(image, dtype=numpy.int16)

    old_pixels = render(old_page)
    new_pixels = render(new_page)
    threshold = 48
    old_only = old_pixels < new_pixels - threshold
    new_only = new_pixels < old_pixels - threshold
    shared = numpy.minimum(old_pixels, new_pixels)
    faded = (255 - (255 - shared) * 0.55).astype(numpy.uint8)
    overlay = numpy.stack([faded, faded, faded], axis=-1)
    overlay[old_only] = (int(REMOVED_COLOR[0] * 255), int(REMOVED_COLOR[1] * 255), int(REMOVED_COLOR[2] * 255))
    overlay[new_only] = (int(ADDED_COLOR[0] * 255), int(ADDED_COLOR[1] * 255), int(ADDED_COLOR[2] * 255))
    changed = float((old_only | new_only).mean())
    buffer = io.BytesIO()
    Image.fromarray(overlay, "RGB").save(buffer, format="PNG", optimize=True)
    return buffer.getvalue(), changed, (width_pt, height_pt)


def _summary_page(report: pymupdf.Document, lines: list[tuple[str, float, bool]]) -> None:
    page = report.new_page(width=595.28, height=841.89)
    regular = font_candidates("sans")
    bold = font_candidates("sans", bold=True)
    y = 80.0
    for text, size, strong in lines:
        if y > 800:
            break
        if text:
            fonts = bold if strong else regular
            while text and text_width(text, fonts, size) > 480:
                text = text[: max(1, len(text) - 6)].rstrip() + "…"
            draw_text_line(page, text, (56, y), fonts, size, color=(0.1, 0.1, 0.15))
        y += size * 1.6
    page.draw_rect(pymupdf.Rect(56, 760, 70, 774), color=None, fill=REMOVED_COLOR, fill_opacity=0.5)
    draw_text_line(page, "Removed or changed in the old version", (78, 771), regular, 10, color=(0.25, 0.25, 0.3))
    page.draw_rect(pymupdf.Rect(300, 760, 314, 774), color=None, fill=ADDED_COLOR, fill_opacity=0.5)
    draw_text_line(page, "Added or changed in the new version", (322, 771), regular, 10, color=(0.25, 0.25, 0.3))


def compare_pdf(job: Job) -> None:
    sources = job.main_inputs()
    if len(sources) != 2:
        raise EngineError("INVALID_OPTIONS", "Add exactly two PDFs to compare: the old version and the new version.")
    mode = opt_str(job.options, "mode", "text", ["text", "overlay"])
    old_source, new_source = sources
    old = open_pdf(old_source)
    new = open_pdf(new_source)
    pair_count = max(old.page_count, new.page_count)
    if pair_count > MAX_COMPARE_PAGES:
        raise EngineError("LIMIT_EXCEEDED", f"Compare supports documents of up to {MAX_COMPARE_PAGES} pages.")

    report = pymupdf.open()
    regular = font_candidates("sans")
    header_lines: list[tuple[str, float, bool]] = [
        ("Comparison report", 22, True),
        (datetime.now(timezone.utc).strftime("Generated %Y-%m-%d %H:%M UTC"), 10, False),
        ("", 8, False),
        (f"Old version: {old_source.name}  ({plural(old.page_count, 'page')})", 11, False),
        (f"New version: {new_source.name}  ({plural(new.page_count, 'page')})", 11, False),
        ("", 8, False),
    ]

    if mode == "text":
        changes, totals, old_pages, new_pages = _text_differences(job, old, new)
        identical = sum(totals.values()) == 0
        has_text = any(page.get_text("text").strip() for page in old) or any(page.get_text("text").strip() for page in new)
        if not has_text:
            raise EngineError("NO_TEXT", "Neither PDF has selectable text, so a text comparison is not possible. Use the “Content overlay” mode instead.")
        header_lines += [
            ("No text differences were found." if identical else "Text differences", 14, True),
            (f"Changed passages: {totals['changed']}", 11, False),
            (f"Added passages: {totals['added']}", 11, False),
            (f"Removed passages: {totals['removed']}", 11, False),
            ("", 8, False),
        ]
        for change in changes[:24]:
            location = f"p.{change['oldPage'] or '-'} > p.{change['newPage'] or '-'}"
            if change["type"] == "changed":
                header_lines.append((f"{location}  “{_clip(change['oldText'], 60)}” > “{_clip(change['newText'], 60)}”", 9, False))
            elif change["type"] == "removed":
                header_lines.append((f"{location}  removed: “{_clip(change['oldText'], 110)}”", 9, False))
            else:
                header_lines.append((f"{location}  added: “{_clip(change['newText'], 110)}”", 9, False))
        _summary_page(report, header_lines)

        for index in range(pair_count):
            left = old[index] if index < old.page_count else None
            right = new[index] if index < new.page_count else None
            left_size = left.rect if left is not None else (right.rect if right is not None else pymupdf.paper_rect("a4"))
            right_size = right.rect if right is not None else left_size
            gap, top = 18.0, 34.0
            spread = report.new_page(width=left_size.width + right_size.width + gap * 3, height=max(left_size.height, right_size.height) + top + gap)
            left_box = pymupdf.Rect(gap, top, gap + left_size.width, top + left_size.height)
            right_box = pymupdf.Rect(gap * 2 + left_size.width, top, gap * 2 + left_size.width + right_size.width, top + right_size.height)
            spread.draw_rect(spread.rect, color=None, fill=(0.93, 0.94, 0.96), overlay=False)
            for box, page_object, document, label in ((left_box, left, old, "Old"), (right_box, right, new, "New")):
                spread.draw_rect(box, color=(0.75, 0.77, 0.82), fill=(1, 1, 1), width=0.5)
                if page_object is not None:
                    spread.show_pdf_page(box, document, index)
                    caption = f"{label} - page {index + 1}"
                else:
                    caption = f"{label} - no page {index + 1}"
                draw_text_line(spread, caption, (box.x0, 22), regular, 10, color=(0.3, 0.32, 0.4))
            job.progress(0.4 + 0.5 * (index + 1) / pair_count, f"Building report page {index + 1} of {pair_count}")
        job.stats.update(
            mode="text",
            identical=identical,
            totals=totals,
            changes=changes,
            pagesChangedOld=sorted(page + 1 for page in old_pages),
            pagesChangedNew=sorted(page + 1 for page in new_pages),
            truncated=sum(totals.values()) > len(changes),
        )
    else:
        differing: list[dict[str, Any]] = []
        overlays: list[tuple[bytes, tuple[float, float]]] = []
        for index in range(pair_count):
            left = old[index] if index < old.page_count else None
            right = new[index] if index < new.page_count else None
            for page_object in (left, right):
                if page_object is not None:
                    make_upright(page_object)
            image, changed, size = _overlay_image(left, right)
            overlays.append((image, size))
            if changed > 0.0002:
                differing.append({"page": index + 1, "changedPercent": round(changed * 100, 2)})
            job.progress(0.85 * (index + 1) / pair_count, f"Overlaying page {index + 1} of {pair_count}")
        identical = not differing
        header_lines += [
            ("No visual differences were found." if identical else "Visual differences", 14, True),
            (f"Pages with differences: {len(differing)} of {pair_count}", 11, False),
            ("", 8, False),
        ]
        for entry in differing[:30]:
            header_lines.append((f"Page {entry['page']}: {entry['changedPercent']}% of the page area differs", 9, False))
        _summary_page(report, header_lines)
        for index, (image, size) in enumerate(overlays):
            page = report.new_page(width=size[0], height=size[1])
            page.insert_image(page.rect, stream=image)
        job.stats.update(mode="overlay", identical=identical, pagesWithDifferences=differing, pages=pair_count)

    output = job.out_path("comparison-report.pdf")
    job.progress(0.95, "Writing the report")
    report.set_metadata({"title": f"Comparison of {old_source.name} and {new_source.name}"})
    save_pdf(report, output)
    report.close()
    old.close()
    new.close()
    job.add_output(output, pages=pair_count + 1)
