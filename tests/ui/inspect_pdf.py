"""What a second reader says about a PDF: the questions the browser tests ask about a result.

    tests/.venv/Scripts/python tests/ui/inspect_pdf.py < question.json

The result of a tool exists in a browser tab only. The tests read it out of the tab and want to
know what is in it - how many pages of which size, whether a phrase can still be found and
where, which fields a form has and what they hold - from a reader that is not the engine that
wrote the file. This one is MuPDF (the PyMuPDF package of tests/requirements.txt), which is no part
of the product: the site never runs it, and nothing of it is in the build.

The question is one JSON object on standard input:

    {"ask": "info" | "search" | "form-fields", "path": "...", "password": null, "options": {...}}

The answer is one JSON object on standard output: what was asked for, or
``{"error": {"code": ..., "message": ...}}`` - PASSWORD_REQUIRED, WRONG_PASSWORD, CORRUPT_FILE,
INVALID_OPTIONS - for a file that cannot be read or a question that cannot be answered.
"""

from __future__ import annotations

import json
import re
import sys
from typing import Any

import pymupdf

MAX_SEARCH_RESULTS = 3000


class Refused(Exception):
    """A question that cannot be answered, with the reason as a code the tests compare with."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def open_pdf(path: str, password: str | None) -> pymupdf.Document:
    try:
        document = pymupdf.open(path, filetype="pdf")
    except Exception:
        raise Refused("CORRUPT_FILE", "The file could not be opened: it is damaged or is not a PDF.") from None
    if document.needs_pass:
        if not password:
            document.close()
            raise Refused("PASSWORD_REQUIRED", "The file is protected with a password.")
        if not document.authenticate(password):
            document.close()
            raise Refused("WRONG_PASSWORD", "The password is not correct.")
    if document.page_count == 0:
        document.close()
        raise Refused("CORRUPT_FILE", "The file has no readable pages.")
    return document


# --------------------------------------------------------------------------- info

METADATA_LABELS = {
    "title": "Title",
    "author": "Author",
    "subject": "Subject",
    "keywords": "Keywords",
    "creator": "Creator",
    "producer": "Producer",
    "creationDate": "Created",
    "modDate": "Modified",
    "trapped": "Trapped",
}


def document_info(document: pymupdf.Document, options: dict[str, Any]) -> dict[str, Any]:
    sizes = [[round(page.rect.width, 2), round(page.rect.height, 2), page.rotation] for page in document.pages(0, min(document.page_count, 300))]
    annotations = 0
    widgets = 0
    for page in document.pages(0, min(document.page_count, 200)):
        annotations += sum(1 for _ in page.annots())
        widgets += sum(1 for _ in page.widgets())
    metadata = document.metadata or {}
    return {
        "pages": document.page_count,
        "pageSizes": sizes,
        "encrypted": bool(document.needs_pass or document.is_encrypted or metadata.get("encryption")),
        "metadata": {label: str(metadata[key])[:300] for key, label in METADATA_LABELS.items() if metadata.get(key)},
        "hasXmp": bool((document.get_xml_metadata() or "").strip()),
        "hasText": any(document[index].get_text("text").strip() for index in range(min(document.page_count, 5))),
        "formFields": widgets,
        "annotations": annotations,
        "attachments": document.embfile_count(),
        "bookmarks": len(document.get_toc(simple=True)),
        "repaired": bool(document.is_repaired),
    }


# --------------------------------------------------------------------------- form fields

FIELD_KINDS = {
    pymupdf.PDF_WIDGET_TYPE_TEXT: "text",
    pymupdf.PDF_WIDGET_TYPE_CHECKBOX: "checkbox",
    pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON: "radio",
    pymupdf.PDF_WIDGET_TYPE_COMBOBOX: "select",
    pymupdf.PDF_WIDGET_TYPE_LISTBOX: "list",
    pymupdf.PDF_WIDGET_TYPE_SIGNATURE: "signature",
    pymupdf.PDF_WIDGET_TYPE_BUTTON: "button",
}
FLAG_READ_ONLY = 1
FLAG_REQUIRED = 2
FLAG_MULTILINE = 1 << 12
FLAG_PASSWORD = 1 << 13


def has_xfa(document: pymupdf.Document) -> bool:
    try:
        kind, value = document.xref_get_key(document.pdf_catalog(), "AcroForm")
        if kind == "xref":
            form_xref = int(value.split()[0])
            return document.xref_get_key(form_xref, "XFA")[0] not in ("null", "")
        return "/XFA" in value
    except Exception:
        return False


def list_form_fields(document: pymupdf.Document) -> list[dict[str, Any]]:
    fields: list[dict[str, Any]] = []
    for page in document:
        width, height = page.rect.width, page.rect.height
        matrix = page.rotation_matrix
        for widget in page.widgets():
            kind = FIELD_KINDS.get(widget.field_type, "unknown")
            # Where the field is on the page as a reader shows it, in shares of its width and height.
            visual = pymupdf.Rect(widget.rect) * matrix
            visual.normalize()
            flags = int(widget.field_flags or 0)
            entry: dict[str, Any] = {
                "name": widget.field_name or "",
                "label": widget.field_label or "",
                "type": kind,
                "page": page.number + 1,
                "rect": [visual.x0 / width, visual.y0 / height, visual.width / width, visual.height / height],
                "readOnly": bool(flags & FLAG_READ_ONLY),
                "required": bool(flags & FLAG_REQUIRED),
            }
            if kind == "text":
                entry["value"] = widget.field_value or ""
                entry["multiline"] = bool(flags & FLAG_MULTILINE)
                entry["password"] = bool(flags & FLAG_PASSWORD)
                entry["maxLength"] = int(widget.text_maxlen or 0)
                entry["fontSize"] = float(widget.text_fontsize or 0)
            elif kind in {"checkbox", "radio"}:
                on_state = widget.on_state()
                entry["onState"] = str(on_state) if on_state not in (None, False) else "Yes"
                entry["checked"] = widget.field_value not in (None, False, "", "Off")
                entry["value"] = widget.field_value if isinstance(widget.field_value, str) else ""
            elif kind in {"select", "list"}:
                choices = []
                for choice in widget.choice_values or []:
                    if isinstance(choice, (list, tuple)):
                        choices.append({"value": str(choice[0]), "label": str(choice[-1])})
                    else:
                        choices.append({"value": str(choice), "label": str(choice)})
                entry["options"] = choices
                entry["value"] = widget.field_value if isinstance(widget.field_value, str) else ""
            fields.append(entry)
    return fields


def form_fields(document: pymupdf.Document, options: dict[str, Any]) -> dict[str, Any]:
    fields = list_form_fields(document)
    return {"fields": fields, "xfa": has_xfa(document) if not fields else False, "pages": document.page_count}


# --------------------------------------------------------------------------- search

# Letters that a font draws as one glyph ("ffi") are read as the letters they stand for.
SEARCH_FLAGS = pymupdf.TEXTFLAGS_SEARCH & ~pymupdf.TEXT_PRESERVE_LIGATURES
RAW_FLAGS = pymupdf.TEXTFLAGS_RAWDICT & ~pymupdf.TEXT_PRESERVE_IMAGES & ~pymupdf.TEXT_PRESERVE_LIGATURES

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

Characters = list[tuple[str, tuple[float, float, float, float]]]


def luhn_valid(text: str) -> bool:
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


def spread_ligature_boxes(characters: Characters) -> Characters:
    """Give every letter of an expanded ligature the box of the whole glyph.

    MuPDF expands "ffi" into three letters: the first carries the box of the glyph, the others
    an empty box at its right edge. A match that begins inside the ligature ("ice" in "office")
    would otherwise have no place on the page.
    """
    spread: Characters = []
    glyph_box: tuple[float, float, float, float] | None = None
    for character, bbox in characters:
        empty = bbox[2] - bbox[0] <= 0.01
        if glyph_box is not None and empty and abs(bbox[0] - glyph_box[2]) <= 0.01 and not character.isspace():
            spread.append((character, glyph_box))
        else:
            spread.append((character, bbox))
            glyph_box = None if character.isspace() else bbox
    return spread


def line_characters(page: pymupdf.Page) -> list[Characters]:
    """Characters with their boxes, one list per line of text."""
    lines: list[Characters] = []
    for block in page.get_text("rawdict", flags=RAW_FLAGS).get("blocks", []):
        for line in block.get("lines", []):
            characters = [(char.get("c", ""), tuple(char.get("bbox", (0, 0, 0, 0)))) for span in line.get("spans", []) for char in span.get("chars", [])]
            if characters:
                lines.append(spread_ligature_boxes(characters))
    return lines


def find_matches(page: pymupdf.Page, terms: list[str], patterns: list[str]) -> list[dict[str, Any]]:
    """Where phrases and patterns of sensitive data stand on a page."""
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

    for characters in line_characters(page):
        text = "".join(character for character, _ in characters)
        for name, pattern in searches:
            for found in pattern.finditer(text):
                if name == "card" and not luhn_valid(found.group(0)):
                    continue
                boxes = [bbox for character, bbox in characters[found.start() : found.end()] if not character.isspace()]
                if not boxes:
                    continue
                rect = pymupdf.Rect(min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))
                if name == "text" and covered(rect):
                    continue
                matches.append({"rect": rect, "text": found.group(0), "kind": name})
    return matches


def search(document: pymupdf.Document, options: dict[str, Any]) -> dict[str, Any]:
    terms = [str(term) for term in (options.get("terms") or []) if str(term).strip()][:100]
    patterns = [str(name) for name in (options.get("patterns") or []) if str(name) in PATTERNS]
    if not terms and not patterns:
        raise Refused("INVALID_OPTIONS", "Nothing to search for: give terms or patterns.")
    matches: list[dict[str, Any]] = []
    truncated = False
    has_text = False
    for page in document:
        width, height = page.rect.width, page.rect.height
        if not has_text and page.get_text("text").strip():
            has_text = True
        for match in find_matches(page, terms, patterns):
            # Text is found where the page holds it; a reader shows the page turned.
            rect = match["rect"] * page.rotation_matrix
            rect.normalize()
            matches.append(
                {
                    "page": page.number + 1,
                    "rect": [rect.x0 / width, rect.y0 / height, rect.width / width, rect.height / height],
                    "text": match["text"][:120],
                    "kind": match["kind"],
                }
            )
            if len(matches) >= MAX_SEARCH_RESULTS:
                truncated = True
                break
        if truncated:
            break
    return {"matches": matches, "truncated": truncated, "hasText": has_text}


QUESTIONS = {"info": document_info, "form-fields": form_fields, "search": search}


def answer(question: dict[str, Any]) -> dict[str, Any]:
    try:
        ask = QUESTIONS.get(str(question.get("ask") or ""))
        if ask is None:
            raise Refused("INVALID_OPTIONS", f"Unknown question: {question.get('ask')!r}. Known: {', '.join(QUESTIONS)}.")
        options = question.get("options")
        document = open_pdf(str(question.get("path") or ""), question.get("password") or None)
        try:
            return ask(document, options if isinstance(options, dict) else {})
        finally:
            document.close()
    except Refused as refused:
        return {"error": {"code": refused.code, "message": refused.message}}


def main() -> None:
    # MuPDF says what it thinks of a damaged file, and PyMuPDF of a form it finds odd, on standard
    # output: that goes to standard error, so that the answer is all there is to read.
    pymupdf.TOOLS.mupdf_display_errors(False)
    pymupdf.TOOLS.mupdf_display_warnings(False)
    answers = sys.stdout.buffer
    sys.stdout = sys.stderr
    if hasattr(pymupdf, "set_messages"):
        pymupdf.set_messages(stream=sys.stderr)
    try:
        question = json.loads(sys.stdin.buffer.read().decode("utf-8"))
        if not isinstance(question, dict):
            raise ValueError("the question must be an object")
    except Exception as error:
        question = None
        reply: dict[str, Any] = {"error": {"code": "INVALID_OPTIONS", "message": f"The question is not valid JSON: {error}"}}
    if question is not None:
        reply = answer(question)
    answers.write(json.dumps(reply, ensure_ascii=False).encode("utf-8"))
    answers.write(b"\n")
    answers.flush()


if __name__ == "__main__":
    main()
