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
``blanked``  a list of such regions that lie on a picture of the page. The answer says, for
             each, what the picture ITSELF holds there - taken out of the file, not drawn with
             what lies over it: how far its pixels are apart, and its brightest one. Under a
             redaction that is one colour; anything else is what was to be removed.
``colour``   ``{"page": 1, "rgb": [red, green, blue]}``: the answer says which part of that
             page, as MuPDF draws it, has this colour - a background that was printed, or was
             not.
``absent``   a list of texts that must not be in the file at all. qpdf unpacks every stream, and
             the answer names those that still stand somewhere - in what a page draws, in a
             remark, in what the document says about itself -, written plainly or as the
             numbers of their letters.
"""

from __future__ import annotations

import io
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


def blanked(document: pymupdf.Document, regions: list[list[float]]) -> list[dict[str, object]]:
    """What the pictures of the file hold inside each region: the pixels as they are stored."""
    answers: list[dict[str, object]] = []
    for number, left, top, right, bottom in regions:
        page = document[int(number) - 1]
        # The page as a reader shows it; the samples are not turned, so this is where the picture is.
        box = pymupdf.Rect(left * page.rect.width, top * page.rect.height, right * page.rect.width, bottom * page.rect.height)
        answer: dict[str, object] = {"picture": False}
        for item in page.get_images(full=True):
            for placed in page.get_image_rects(item[0]):
                if answer["picture"] or not placed.contains(box):
                    continue
                pixels = pymupdf.Pixmap(document, item[0])
                if pixels.alpha or pixels.colorspace is None or pixels.colorspace.n != 3:
                    pixels = pymupdf.Pixmap(pymupdf.csRGB, pixels)
                    if pixels.alpha:
                        pixels = pymupdf.Pixmap(pixels, 0)
                across, down = pixels.width / placed.width, pixels.height / placed.height
                # A tenth is left out at every side: a picture that is packed with loss rings at an edge.
                inset_x, inset_y = (box.width * across) / 10, (box.height * down) / 10
                x0, x1 = int((box.x0 - placed.x0) * across + inset_x), int((box.x1 - placed.x0) * across - inset_x)
                y0, y1 = int((box.y0 - placed.y0) * down + inset_y), int((box.y1 - placed.y0) * down - inset_y)
                lowest, highest = 255, 0
                samples, stride = pixels.samples, pixels.width * 3
                for row in range(y0, y1):
                    line = samples[row * stride + x0 * 3 : row * stride + x1 * 3]
                    lowest, highest = min(lowest, min(line)), max(highest, max(line))
                answer = {"picture": True, "pixels": [x1 - x0, y1 - y0], "spread": highest - lowest, "brightest": highest}
        answers.append(answer)
    return answers


def coloured(document: pymupdf.Document, wanted: dict[str, object]) -> float:
    """Which part of a page has a colour, give or take what a renderer does at the edge of a shape."""
    pixels = document[int(wanted["page"]) - 1].get_pixmap(dpi=COMPARED_AT, alpha=False, colorspace=pymupdf.csRGB)
    red, green, blue = (int(value) for value in wanted["rgb"])
    samples = pixels.samples
    count = 0
    for at in range(0, pixels.width * pixels.height * 3, 3):
        if abs(samples[at] - red) <= 12 and abs(samples[at + 1] - green) <= 12 and abs(samples[at + 2] - blue) <= 12:
            count += 1
    return round(count / max(1, pixels.width * pixels.height), 5)


def still_there(pdf: pikepdf.Pdf, texts: list[str]) -> list[str]:
    """The texts that stand somewhere in the file once every stream is unpacked."""
    forms: dict[str, list[bytes]] = {}
    for text in texts:
        plain = [text.encode("utf-8"), text.encode("utf-16-be"), text.encode("latin-1", "ignore")]
        # A string may also be written as the numbers of its bytes.
        forms[text] = [form for form in {*plain, *(form.hex().encode() for form in plain), *(form.hex().upper().encode() for form in plain)} if form]
    found: set[str] = set()

    def look(data: bytes) -> None:
        for text, wanted in forms.items():
            if text not in found and any(form in data for form in wanted):
                found.add(text)

    for item in pdf.objects:
        try:
            # Resolved: the object itself, not the number it is known by.
            look(item.unparse(resolved=True))
            if isinstance(item, pikepdf.Stream):
                try:
                    look(item.read_bytes())
                except Exception:  # a stream qpdf cannot unpack is looked at as it is stored
                    look(item.read_raw_bytes())
        except Exception:  # an object that cannot be written out holds no text either
            continue
    look(pdf.trailer.unparse(resolved=True))
    return [text for text in texts if text in found]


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
            # (An entry that holds "nothing" says nothing: it is the same as no entry, and a program that writes the file anew may leave it out.)
            found["details"] = {str(key): str(value) for key, value in (pdf.docinfo or {}).items() if value is not None}
            found["hasXmp"] = "/Metadata" in pdf.Root
            found["outline"] = len(list(pdf.open_outline().root)) if "/Outlines" in pdf.Root else 0
            found["hasForm"] = "/AcroForm" in pdf.Root
            # Arranged for fast web view: a reader can show the first page before the rest has arrived.
            # qpdf also checks that the tables such a file begins with say where everything is.
            found["linearized"] = bool(pdf.is_linearized)
            if found["linearized"]:
                said = io.StringIO()
                found["linearizationSound"] = bool(pdf.check_linearization(said))
                found["linearizationSays"] = said.getvalue().strip()[:300]
            if look.get("absent"):
                found["stillThere"] = still_there(pdf, look["absent"])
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
    # How the pictures of each page are stored: their colours, and their width and height in pixels.
    found["pictures"] = [[{"colours": item[5], "width": item[2], "height": item[3]} for item in page.get_images(full=True)] for page in pages]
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
    if look.get("blanked"):
        found["blanked"] = blanked(document, look["blanked"])
    if look.get("colour"):
        found["coloured"] = coloured(document, look["colour"])
    document.close()
    found["ok"] = not found["problems"] and not found["repairedByMuPDF"]
    print(json.dumps(found))


if __name__ == "__main__":
    main()
