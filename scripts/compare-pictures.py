"""How far apart pairs of files are in what they show, pixel by pixel.

    engine/.venv/Scripts/python scripts/compare-pictures.py pairs.json

`pairs.json` is a list of [first file, second file]. Prints one line of JSON: for every pair the
size of the pictures, the largest difference of any colour of any pixel (of 255), the mean
difference, and the share of the pixels that differ at all. Used by
scripts/make-engine-reference.mjs to check that the files of the WebAssembly engine show what
those of the native engine show.

A file may be

- a picture;
- a PDF whose pages are pictures (Flatten PDF, "to images"): the picture of every page is taken
  out of it, and the pages are compared one by one;
- any other PDF - one that holds pictures the engine made, among text and drawings: every page
  is drawn, as a reader draws it, and the drawings are compared. Both files must have the same
  pages, of the same sizes, with the same text;
- a web page: the pictures written into it are compared one by one, and everything else in it
  has to be the same, character for character;
- anything else - plain text: it has to be the same, byte for byte.

The answer for a file with several pictures is for all of them together, with the size of the
first.

A development tool: Pillow and PyMuPDF are not part of the product.
"""

import base64
import io
import json
import re
import sys

from PIL import Image, ImageChops, ImageStat

# A page that is drawn to be compared: enough to see a letter, small enough to be quick.
DRAWN_DPI = 100
PICTURE_IN_A_PAGE = re.compile(rb"data:image/(?:png|jpeg);base64,([A-Za-z0-9+/=]+)")


class Unlike(Exception):
    """The two files are not the same kind of thing, or differ where nothing may differ."""


def kind_of(path):
    with open(path, "rb") as handle:
        head = handle.read(64)
    if head.startswith(b"%PDF-"):
        return "pdf"
    if head.lstrip().lower().startswith(b"<!doctype html"):
        return "html"
    if head.startswith((b"\x89PNG", b"\xff\xd8\xff")):
        return "picture"
    return "text"


def one_picture_a_page(document):
    """The one picture of every page, or nothing if a page is anything else."""
    pictures = []
    for page in document:
        found = page.get_images(full=True)
        if len(found) != 1 or page.get_text("text").strip() or page.get_drawings():
            return None
        pictures.append(Image.open(io.BytesIO(document.extract_image(found[0][0])["image"])))
    return pictures


def pictures_of_pdfs(first, second):
    import pymupdf

    one, other = pymupdf.open(first), pymupdf.open(second)
    if one.page_count != other.page_count:
        raise Unlike(f"{one.page_count} pages against {other.page_count}")
    ones, others = one_picture_a_page(one), one_picture_a_page(other)
    if ones is not None and others is not None:
        return ones, others
    ones, others = [], []
    for page, twin in zip(one, other):
        if abs(page.rect.width - twin.rect.width) > 0.01 or abs(page.rect.height - twin.rect.height) > 0.01:
            raise Unlike(f"page {page.number + 1}: {page.rect} against {twin.rect}")
        if page.get_text("text") != twin.get_text("text"):
            raise Unlike(f"page {page.number + 1}: the text differs")
        for source, target in ((page, ones), (twin, others)):
            drawn = source.get_pixmap(dpi=DRAWN_DPI, alpha=False)
            target.append(Image.frombytes("RGB", (drawn.width, drawn.height), drawn.samples))
    return ones, others


def pictures_of_pages(first, second):
    """The pictures written into two web pages; everything around them has to be the same."""
    texts = [open(path, "rb").read() for path in (first, second)]
    if PICTURE_IN_A_PAGE.sub(b"data:image;base64,", texts[0]) != PICTURE_IN_A_PAGE.sub(b"data:image;base64,", texts[1]):
        raise Unlike("the web pages differ outside their pictures")
    return [[Image.open(io.BytesIO(base64.b64decode(found))) for found in PICTURE_IN_A_PAGE.findall(text)] for text in texts]


def pictures_of(first, second):
    kinds = kind_of(first), kind_of(second)
    if kinds[0] != kinds[1]:
        raise Unlike(f"a {kinds[0]} file against a {kinds[1]} file")
    if kinds[0] == "pdf":
        return pictures_of_pdfs(first, second)
    if kinds[0] == "html":
        return pictures_of_pages(first, second)
    if kinds[0] == "picture":
        return [Image.open(first)], [Image.open(second)]
    if open(first, "rb").read() != open(second, "rb").read():
        raise Unlike("the texts differ")
    return [], []


def compare(one, other):
    if one.size != other.size or one.mode != other.mode:
        return {"same": False, "reason": f"{one.size} {one.mode} against {other.size} {other.mode}"}
    mode = "RGBA" if "A" in one.mode else "RGB"
    difference = ImageChops.difference(one.convert(mode), other.convert(mode))
    bands = difference.getextrema()
    largest = max(high for _, high in (bands if isinstance(bands[0], tuple) else [bands]))
    histogram = difference.convert("L").histogram()
    return {
        "same": True,
        "width": one.width,
        "height": one.height,
        "largest": largest,
        "mean": sum(ImageStat.Stat(difference).mean) / len(mode),
        "differing": sum(histogram[1:]) / (one.width * one.height),
    }


results = []
for first, second in json.load(open(sys.argv[1], encoding="utf-8")):
    try:
        ones, others = pictures_of(first, second)
    except Unlike as unlike:
        results.append({"same": False, "reason": str(unlike)})
        continue
    if len(ones) != len(others):
        results.append({"same": False, "reason": f"{len(ones)} pictures against {len(others)}"})
        continue
    if not ones:
        # Text that is the same, or a web page without pictures: nothing can differ.
        results.append({"same": True, "width": 0, "height": 0, "largest": 0, "mean": 0.0, "differing": 0.0})
        continue
    parts = [compare(one, other) for one, other in zip(ones, others)]
    unlike = next((part for part in parts if not part["same"]), None)
    if unlike:
        results.append(unlike)
        continue
    pixels = [part["width"] * part["height"] for part in parts]
    results.append(
        {
            "same": True,
            "width": parts[0]["width"],
            "height": parts[0]["height"],
            "largest": max(part["largest"] for part in parts),
            "mean": round(sum(part["mean"] * count for part, count in zip(parts, pixels)) / sum(pixels), 5),
            "differing": round(sum(part["differing"] * count for part, count in zip(parts, pixels)) / sum(pixels), 6),
        }
    )
print(json.dumps(results))
