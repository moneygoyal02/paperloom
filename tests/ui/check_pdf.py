"""Looks at a result of the browser tests with two readers that had no part in writing it.

    python tests/ui/check_pdf.py <file> [password] [look]

qpdf (through pikepdf) opens the file and checks its syntax; MuPDF (through PyMuPDF) opens it
without repairing anything and reads its pages. Prints one JSON object with what they found.

``look`` is a JSON object that asks for more:

``phrases``  a list of texts; the answer has, for each, where MuPDF finds it: the page and the
             box, in parts of the page's width and height.
``against``  another PDF - the file the result was made from - with ``regions``, a list of
             ``[page, left, top, right, bottom]`` in parts of the page. Both files are drawn by
             MuPDF, and the answer says for each region which part of it looks different, and
             for each page that has a region which part of the rest of it does.
"""

from __future__ import annotations

import json
import sys

import pikepdf
import pymupdf

PAGES_READ = 60
# Dots per inch at which pages are drawn to be compared: enough to see a line of one point.
COMPARED_AT = 96
# Two pixels differ when one of their colours is this far apart, of 255.
DIFFERENT = 24


def parts(rect: pymupdf.Rect, page: pymupdf.Page) -> list[float]:
    """A box in parts of the page as a reader shows it."""
    width, height = page.rect.width, page.rect.height
    return [round(rect.x0 / width, 4), round(rect.y0 / height, 4), round(rect.x1 / width, 4), round(rect.y1 / height, 4)]


def changed(result: pymupdf.Document, original: pymupdf.Document, regions: list[list[float]]) -> dict[str, object]:
    """Which part of each region looks different from the original, and which part of the rest of its page."""
    by_page: dict[int, list[tuple[int, list[float]]]] = {}
    for index, region in enumerate(regions):
        by_page.setdefault(int(region[0]), []).append((index, region[1:]))
    inside: list[float | None] = [None] * len(regions)
    outside: dict[str, float] = {}
    for number, wanted in by_page.items():
        ours = result[number - 1].get_pixmap(dpi=COMPARED_AT, alpha=False, colorspace=pymupdf.csRGB)
        theirs = original[number - 1].get_pixmap(dpi=COMPARED_AT, alpha=False, colorspace=pymupdf.csRGB)
        if (ours.width, ours.height) != (theirs.width, theirs.height):
            raise ValueError(f"page {number} has another size than in the original")
        width, height = ours.width, ours.height
        a, b = ours.samples, theirs.samples
        differs = bytearray(width * height)
        for pixel in range(width * height):
            at = pixel * 3
            if abs(a[at] - b[at]) > DIFFERENT or abs(a[at + 1] - b[at + 1]) > DIFFERENT or abs(a[at + 2] - b[at + 2]) > DIFFERENT:
                differs[pixel] = 1
        covered = bytearray(width * height)
        for index, (left, top, right, bottom) in wanted:
            x0, x1 = max(0, int(left * width)), min(width, int(right * width) + 1)
            y0, y1 = max(0, int(top * height)), min(height, int(bottom * height) + 1)
            count = 0
            for row in range(y0, y1):
                start = row * width
                count += sum(differs[start + x0 : start + x1])
                covered[start + x0 : start + x1] = b"\x01" * (x1 - x0)
            inside[index] = round(count / max(1, (x1 - x0) * (y1 - y0)), 4)
        rest = sum(1 for pixel in range(width * height) if differs[pixel] and not covered[pixel])
        outside[str(number)] = round(rest / max(1, width * height - sum(covered)), 5)
    return {"inside": inside, "outside": outside}


def main() -> None:
    path = sys.argv[1]
    password = sys.argv[2] if len(sys.argv) > 2 else ""
    look = json.loads(sys.argv[3]) if len(sys.argv) > 3 else {}
    found: dict[str, object] = {"ok": False, "passwordRequired": False}

    try:
        with pikepdf.open(path, password=password) as pdf:
            found["pages"] = len(pdf.pages)
            found["encrypted"] = bool(pdf.is_encrypted)
            found["problems"] = [str(problem) for problem in pdf.check_pdf_syntax()]
            found["details"] = {str(key): str(value) for key, value in (pdf.docinfo or {}).items()}
            found["hasXmp"] = "/Metadata" in pdf.Root
            found["outline"] = len(list(pdf.open_outline().root)) if "/Outlines" in pdf.Root else 0
            found["hasForm"] = "/AcroForm" in pdf.Root
            if pdf.is_encrypted:
                allow = pdf.allow
                found["encryption"] = {
                    "revision": pdf.encryption.R,
                    "bits": pdf.encryption.bits,
                    "openedAsOwner": bool(pdf.owner_password_matched),
                    "openedAsUser": bool(pdf.user_password_matched),
                    "allow": {name: bool(getattr(allow, name)) for name in ("accessibility", "extract", "modify_annotation", "modify_assembly", "modify_form", "modify_other", "print_lowres", "print_highres")},
                }
    except pikepdf.PasswordError:
        found["passwordRequired"] = True
        print(json.dumps(found))
        return
    except Exception as error:  # the file is not a PDF a strict reader accepts
        found["error"] = f"{type(error).__name__}: {error}"[:300]
        print(json.dumps(found))
        return

    document = pymupdf.open(path, filetype="pdf")
    if document.needs_pass and not document.authenticate(password):
        found["error"] = "MuPDF does not accept the password that qpdf accepted."
        print(json.dumps(found))
        return
    found["repairedByMuPDF"] = bool(document.is_repaired)
    pages = list(document.pages(0, min(document.page_count, PAGES_READ)))
    found["texts"] = [page.get_text("text") for page in pages]
    found["rotations"] = [page.rotation for page in pages]
    # As a reader shows the page: after its rotation.
    found["sizes"] = [[round(page.rect.width, 1), round(page.rect.height, 1)] for page in pages]
    found["images"] = [len(page.get_images(full=True)) for page in pages]
    found["fonts"] = sorted({font[3] for page in pages for font in page.get_fonts(full=True)})
    # What a reader lists beside the page: remarks of every kind, each with what it says and where it is.
    found["annotations"] = [
        [{"type": annotation.type[1], "box": parts(annotation.rect, page), "says": annotation.info.get("content", ""), "by": annotation.info.get("title", "")} for annotation in page.annots()] for page in pages
    ]
    # The fields of a form with their values, as a reader that fills forms sees them.
    fields: dict[str, object] = {}
    for page in pages:
        for widget in page.widgets():
            kind = widget.field_type_string
            if kind == "RadioButton":
                # Every button of a group has the name of the group; the one that is on gives its value.
                if widget.field_value not in (None, "", "Off", False):
                    fields[widget.field_name] = widget.on_state() if widget.field_value is True else widget.field_value
                else:
                    fields.setdefault(widget.field_name, "")
            elif kind == "CheckBox":
                fields[widget.field_name] = widget.field_value not in (None, "", "Off", False)
            else:
                fields[widget.field_name] = widget.field_value
    found["fields"] = fields

    if look.get("phrases"):
        found["phrases"] = {phrase: [{"page": page.number + 1, "box": parts(rect, page)} for page in pages for rect in page.search_for(phrase)] for phrase in look["phrases"]}
    if look.get("against"):
        original = pymupdf.open(look["against"], filetype="pdf")
        if original.needs_pass:
            original.authenticate(look.get("againstPassword", password))
        found["changed"] = changed(document, original, look.get("regions", []))
        original.close()
    document.close()
    found["ok"] = not found["problems"] and not found["repairedByMuPDF"]
    print(json.dumps(found))


if __name__ == "__main__":
    main()
