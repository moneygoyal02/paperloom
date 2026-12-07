"""Read the text of a picture of a page, for the native program of the Rust engine in the tests.

The engine does not recognise text itself: in a browser that is Tesseract compiled to
WebAssembly, a module that is fetched when a scanned page is to be read. The native program is
handed a helper by whoever runs it; the tests hand it this one, which uses the Tesseract that
PyMuPDF brings, with the language data of the site (public/engine).

    python ocr_helper.py <folder with language data> <file of pixels> <width> <height> <dpi>

The file holds four bytes for every pixel: red, green, blue and an alpha that says nothing.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pymupdf


def main() -> int:
    tessdata, picture = sys.argv[1], Path(sys.argv[2])
    width, height, dpi = int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
    with_alpha = pymupdf.Pixmap(pymupdf.csRGB, width, height, picture.read_bytes(), True)
    pixels = pymupdf.Pixmap(with_alpha, 0)
    pixels.set_dpi(dpi, dpi)
    # The recognised text comes back as an invisible layer of a PDF page.
    page = pymupdf.open("pdf", pixels.pdfocr_tobytes(language="eng", tessdata=tessdata))[0]
    sys.stdout.buffer.write(page.get_text("text").encode("utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
