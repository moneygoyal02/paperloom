"""Large files for measuring what the tools that draw pages need.

    engine/.venv/Scripts/python scripts/make-large-render-samples.py tests/.tmp/large-render

Used by scripts/measure-engine-memory.mjs, which runs this script when a file is missing. The
sample files of the engine check are small, and the large files that script makes for the other
tools hold bytes that are not pictures - which the tools that only move pages never notice, and
a tool that draws them does. So real ones are made here:

  album-16.pdf, album-64.pdf   photographs of 12 megapixels, one to a page, as a phone takes them
  scan-64.pdf                  a scan of 38 sheets: A4 at 300 dpi, grey, JPEG
  plan-a0.pdf                  one sheet of A0 with lines and labels, as a building plan has them
  text-5000.pdf                5,000 pages of text

A development tool: PyMuPDF, Pillow and numpy are not part of the product. The files are not kept
in the repository; the same call writes the same files again.
"""

import io
import sys
from pathlib import Path

import numpy
import pymupdf
from PIL import Image

target = Path(sys.argv[1])
target.mkdir(parents=True, exist_ok=True)


def photograph(width: int, height: int, seed: int, grey: bool = False) -> bytes:
    """A JPEG file like a camera writes: soft shapes, a texture, and the noise of a sensor."""
    random = numpy.random.default_rng(seed)
    bands = 1 if grey else 3
    coarse = random.integers(40, 216, size=(height // 250 + 2, width // 250 + 2, bands), dtype=numpy.uint8)
    medium = random.integers(0, 60, size=(height // 12 + 2, width // 12 + 2, bands), dtype=numpy.uint8)
    mode = "L" if grey else "RGB"
    shape = (lambda array: array[:, :, 0]) if grey else (lambda array: array)
    soft = numpy.asarray(Image.fromarray(shape(coarse), mode).resize((width, height), Image.BICUBIC), dtype=numpy.int16)
    texture = numpy.asarray(Image.fromarray(shape(medium), mode).resize((width, height), Image.BILINEAR), dtype=numpy.int16)
    noise = random.integers(-7, 8, size=soft.shape, dtype=numpy.int16)
    pixels = numpy.clip(soft + texture - 30 + noise, 0, 255).astype(numpy.uint8)
    packed = io.BytesIO()
    Image.fromarray(pixels, mode).save(packed, "JPEG", quality=90)
    return packed.getvalue()


def sheet(width: int, height: int, seed: int) -> bytes:
    """A scanned sheet: paper that is not quite white, lines of "writing", the noise of a scanner."""
    random = numpy.random.default_rng(seed)
    pixels = numpy.full((height, width), 236, dtype=numpy.int16)
    line = 220
    while line < height - 260:
        length = int(random.integers(width // 2, width - 400))
        words = random.integers(0, 2, size=(1, length // 14 + 1), dtype=numpy.int16).repeat(14, axis=1)[:, :length]
        pixels[line : line + 34, 200 : 200 + length] -= 190 * words
        line += 74
    pixels += random.integers(-9, 10, size=pixels.shape, dtype=numpy.int16)
    packed = io.BytesIO()
    Image.fromarray(numpy.clip(pixels, 0, 255).astype(numpy.uint8), "L").save(packed, "JPEG", quality=85)
    return packed.getvalue()


def save(document: pymupdf.Document, name: str) -> None:
    file = target / name
    document.save(file, deflate=True, garbage=0)
    document.close()
    print(f"{name}: {file.stat().st_size / 1_000_000:.1f} MB")


def album(name: str, megabytes: int) -> None:
    document = pymupdf.open()
    seed = 0
    size = 0
    while size < megabytes * 1_000_000:
        seed += 1
        picture = photograph(4000, 3000, 1000 + seed)
        size += len(picture)
        page = document.new_page(width=842, height=595)
        page.insert_image(pymupdf.Rect(40, 30, 802, 541), stream=picture)
        page.insert_text((40, 566), f"Photograph {seed}, taken for measuring", fontsize=11)
    save(document, name)


def scan(name: str, sheets: int) -> None:
    document = pymupdf.open()
    for number in range(1, sheets + 1):
        page = document.new_page(width=595, height=842)
        page.insert_image(page.rect, stream=sheet(2480, 3508, 5000 + number))
    save(document, name)


def plan(name: str) -> None:
    document = pymupdf.open()
    # A0: 841 x 1189 mm.
    page = document.new_page(width=2384, height=3370)
    shape = page.new_shape()
    for column in range(0, 2385, 40):
        shape.draw_line((column, 0), (column, 3370))
    for row in range(0, 3371, 40):
        shape.draw_line((0, row), (2384, row))
    shape.finish(color=(0.75, 0.8, 0.9), width=0.4)
    random = numpy.random.default_rng(7)
    for room in range(160):
        left, top = (float(value) for value in random.integers(60, 2100, size=2) * (1, 1.45))
        width, height = (float(value) for value in random.integers(80, 420, size=2))
        shape.draw_rect(pymupdf.Rect(left, top, left + width, top + height))
        shape.finish(color=(0.1, 0.1, 0.15), fill=(0.96, 0.95, 0.9) if room % 3 else None, width=1.6)
        shape.insert_text((left + 8, top + 18), f"Room {room + 1}  {width * height / 800:.1f} m²", fontsize=9)
    shape.commit()
    save(document, name)


def text(name: str, pages: int) -> None:
    document = pymupdf.open()
    words = "The quarterly figures follow the plan closely and every department reports its own numbers in the table below".split()
    for number in range(1, pages + 1):
        page = document.new_page(width=595, height=842)
        lines = [" ".join(words[(number + line + offset) % len(words)] for offset in range(11)) for line in range(44)]
        page.insert_text((56, 72), f"Page {number}\n\n" + "\n".join(lines), fontsize=10)
    save(document, name)


wanted = {
    "album-16.pdf": lambda: album("album-16.pdf", 16),
    "album-64.pdf": lambda: album("album-64.pdf", 64),
    "scan-64.pdf": lambda: scan("scan-64.pdf", 38),
    "plan-a0.pdf": lambda: plan("plan-a0.pdf"),
    "text-5000.pdf": lambda: text("text-5000.pdf", 5000),
}
for name, make in wanted.items():
    if not (target / name).exists():
        make()
