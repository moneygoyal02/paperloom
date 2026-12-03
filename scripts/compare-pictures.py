"""How far apart pairs of picture files are, pixel by pixel.

    engine/.venv/Scripts/python scripts/compare-pictures.py pairs.json

`pairs.json` is a list of [first file, second file]. Prints one line of JSON: for every pair the
size of the pictures, the largest difference of any colour of any pixel (of 255), the mean
difference, and the share of the pixels that differ at all. Used by
scripts/make-engine-reference.mjs to check that the pictures of the WebAssembly engine show what
those of the native engine show.

A file may also be a PDF whose pages are pictures (Flatten PDF, "to images"): then the picture of
every page is taken out of it, the pages are compared one by one, and the answer is for all of
them together - with the size of the first.

A development tool: Pillow and PyMuPDF are not part of the product.
"""

import io
import json
import sys

from PIL import Image, ImageChops, ImageStat


def pictures_of(path):
    """The pictures a file holds: itself, or the one picture of every page of a PDF."""
    with open(path, "rb") as handle:
        if handle.read(5) != b"%PDF-":
            return [Image.open(path)]
    import pymupdf

    document = pymupdf.open(path)
    pictures = []
    for page in document:
        found = page.get_images(full=True)
        if len(found) != 1:
            raise SystemExit(f"{path}: page {page.number + 1} holds {len(found)} pictures, not one")
        pictures.append(Image.open(io.BytesIO(document.extract_image(found[0][0])["image"])))
    return pictures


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
    ones, others = pictures_of(first), pictures_of(second)
    if len(ones) != len(others):
        results.append({"same": False, "reason": f"{len(ones)} pictures against {len(others)}"})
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
