"""Looks at a picture the browser tests got, with programs that had no part in making it.

    python tests/ui/check_picture.py <picture> [<pdf> <page> <dpi> [password]]

Pillow opens the picture and says what it is. With a PDF, a page number (from 1) and a
resolution, MuPDF (through PyMuPDF) draws that page at that resolution, and the two pictures are
compared pixel by pixel: the picture has to show what a second renderer shows. Prints one JSON
object.
"""

from __future__ import annotations

import io
import json
import sys

import pymupdf
from PIL import Image, ImageChops, ImageStat


def main() -> None:
    found: dict[str, object] = {"ok": False}
    try:
        picture = Image.open(sys.argv[1])
        picture.load()
    except Exception as error:  # not a picture Pillow reads
        found["error"] = f"{type(error).__name__}: {error}"[:300]
        print(json.dumps(found))
        return
    found.update(format=picture.format, width=picture.width, height=picture.height, mode=picture.mode)
    density = picture.info.get("dpi")
    found["dpi"] = [round(float(density[0])), round(float(density[1]))] if density else None
    if "A" in picture.mode:
        alpha = picture.getchannel("A")
        histogram = alpha.histogram()
        found["clearShare"] = round(histogram[0] / (picture.width * picture.height), 4)
        found["opaqueShare"] = round(histogram[255] / (picture.width * picture.height), 4)
    found["ok"] = True

    if len(sys.argv) > 4:
        document = pymupdf.open(sys.argv[2])
        if document.needs_pass:
            document.authenticate(sys.argv[5] if len(sys.argv) > 5 else "")
        page = document[int(sys.argv[3]) - 1]
        zoom = float(sys.argv[4]) / 72
        grey = picture.mode in ("L", "LA")
        drawn = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csGRAY if grey else pymupdf.csRGB, alpha=False)
        theirs = Image.open(io.BytesIO(drawn.tobytes("png"))).convert("L" if grey else "RGB")
        ours = picture
        if "A" in picture.mode:
            # What shows through is white paper, as in the other picture.
            paper = Image.new("RGBA" if not grey else "LA", picture.size, (255, 255, 255, 255) if not grey else (255, 255))
            ours = Image.alpha_composite(paper.convert("RGBA"), picture.convert("RGBA"))
        ours = ours.convert("L" if grey else "RGB")
        found["against"] = {"renderer": f"MuPDF {pymupdf.mupdf_version}", "width": theirs.width, "height": theirs.height}
        if ours.size == theirs.size:
            difference = ImageChops.difference(ours, theirs)
            bands = len(ours.getbands())
            found["against"]["meanDifference"] = round(sum(ImageStat.Stat(difference).mean) / bands, 3)
            # Looked at coarsely - sixteen pixels as one - small differences at edges go, and
            # anything that is missing or misplaced stays.
            small = (max(1, ours.width // 4), max(1, ours.height // 4))
            coarse = ImageChops.difference(ours.resize(small, Image.Resampling.BOX).convert("L"), theirs.resize(small, Image.Resampling.BOX).convert("L"))
            histogram = coarse.histogram()
            found["against"]["coarseShare"] = round(sum(histogram[48:]) / (small[0] * small[1]), 5)
    print(json.dumps(found))


if __name__ == "__main__":
    main()
