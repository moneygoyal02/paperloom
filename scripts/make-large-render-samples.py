"""Large files for measuring what the tools that draw pages need.

    engine/.venv/Scripts/python scripts/make-large-render-samples.py tests/.tmp/large-render

Used by scripts/measure-engine-memory.mjs, which runs this script when a file is missing. The
sample files of the engine check are small, and the large files that script makes for the other
tools hold bytes that are not pictures - which the tools that only move pages never notice, and
a tool that draws them does. So real ones are made here:

  album-16.pdf, album-64.pdf,  photographs of 12 megapixels, one to a page, as a phone takes them
  album-128.pdf
  scan-64.pdf                  a scan of 38 sheets: A4 at 300 dpi, grey, JPEG
  fax-400.pdf                  400 printed sheets as a fax machine or an office scanner stores
                               them: A4 at 300 dpi, black and white, packed with the method of fax
                               group 4 - far smaller than a web page can hold such a sheet
  plan-a0.pdf                  one sheet of A0 with lines and labels, as a building plan has them
  text-5000.pdf                5,000 pages of text
  reviewed-64.pdf              album-64.pdf after a review: remarks of five kinds on every page,
                               and a form with two fields on each
  photo-12mp.jpg, .png, .webp  one photograph of 12 megapixels, as a camera stores it and as
                               programs do that keep every pixel - what a visitor places on a page
  photo-12mp-rgba.png          the same, fading out towards one side (see-through pixels)
  drawing-12mp.png             a drawing of 12 megapixels with see-through ground: few colours,
                               so its file is tiny and says nothing about its pixels
  screenshot-4k.png            a screen of 3840 x 2160 pixels with lines of "text"

A development tool: PyMuPDF, Pillow and numpy are not part of the product. The files are not kept
in the repository; the same call writes the same files again.
"""

import io
import sys
from pathlib import Path

import numpy
import pymupdf
from PIL import Image, ImageDraw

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


def fax_sheet(number: int) -> tuple[bytes, int, int]:
    """A printed page as a fax machine stores it: black and white, packed with the method of group 4."""
    printed = pymupdf.open()
    page = printed.new_page(width=595, height=842)
    words = "The quarterly figures follow the plan closely and every department reports its own numbers in the table below".split()
    lines = [" ".join(words[(number + line + offset) % len(words)] for offset in range(11)) for line in range(44)]
    page.insert_text((56, 72), f"Sheet {number}\n\n" + "\n".join(lines), fontsize=10)
    drawn = page.get_pixmap(dpi=300, colorspace=pymupdf.csGRAY)
    black_and_white = Image.frombytes("L", (drawn.width, drawn.height), drawn.samples).point(lambda value: 255 if value > 128 else 0).convert("1", dither=Image.Dither.NONE)
    packed = io.BytesIO()
    # One strip for the whole sheet: what is packed is then one piece, as a PDF wants it.
    black_and_white.save(packed, "TIFF", compression="group4", tiffinfo={278: drawn.height})
    stored = Image.open(io.BytesIO(packed.getvalue()))
    (offset,), (length,) = stored.tag_v2[273], stored.tag_v2[279]
    return packed.getvalue()[offset : offset + length], drawn.width, drawn.height


def fax(name: str, sheets: int) -> None:
    """Written object by object: no program at hand puts a picture into a PDF packed this way."""
    packed_sheets = [fax_sheet(number) for number in range(1, sheets + 1)]

    def written(black_is_one: bool) -> bytes:
        objects: list[bytes] = [b"", b""]
        kids = []
        for data, width, height in packed_sheets:
            head = (
                f"<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode "
                f"/DecodeParms << /K -1 /Columns {width} /Rows {height} /BlackIs1 {'true' if black_is_one else 'false'} >> /Length {len(data)} >>\nstream\n"
            )
            objects.append(head.encode() + data + b"\nendstream")
            picture = len(objects)
            drawn = b"q 595 0 0 842 0 0 cm /Im0 Do Q"
            objects.append(f"<< /Length {len(drawn)} >>\nstream\n".encode() + drawn + b"\nendstream")
            objects.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 {picture} 0 R >> >> /Contents {picture + 1} 0 R >>".encode())
            kids.append(len(objects))
        objects[0] = b"<< /Type /Catalog /Pages 2 0 R >>"
        objects[1] = f"<< /Type /Pages /Count {len(kids)} /Kids [{' '.join(f'{kid} 0 R' for kid in kids)}] >>".encode()
        file = io.BytesIO()
        file.write(b"%PDF-1.5\n%\xe2\xe3\xcf\xd3\n")
        places = []
        for number, body in enumerate(objects, start=1):
            places.append(file.tell())
            file.write(f"{number} 0 obj\n".encode() + body + b"\nendobj\n")
        table = file.tell()
        file.write(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
        for place in places:
            file.write(f"{place:010d} 00000 n \n".encode())
        file.write(f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{table}\n%%EOF\n".encode())
        return file.getvalue()

    # Which of its two colours a packed sheet calls black is a matter of the program that packed
    # it: the first page is looked at, and has to be a white sheet with dark writing.
    for black_is_one in (False, True):
        file = written(black_is_one)
        first = pymupdf.open(stream=file, filetype="pdf")[0].get_pixmap(dpi=20, colorspace=pymupdf.csGRAY)
        if sum(first.samples) / len(first.samples) > 128:
            (target / name).write_bytes(file)
            print(f"{name}: {len(file) / 1_000_000:.1f} MB")
            return
    raise SystemExit("the sheets of the fax come out dark either way")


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


def reviewed(name: str, source: str) -> None:
    """The album with what a reviewer leaves on it, and a form: for the tools that fill and flatten."""
    document = pymupdf.open(target / source)
    for number, page in enumerate(document, start=1):
        caption = page.search_for("Photograph")
        if caption:
            page.add_highlight_annot(caption[0])
        page.add_text_annot((60, 50), f"Check picture {number}")
        page.add_rect_annot(pymupdf.Rect(100, 100, 300, 220))
        page.add_ink_annot([[(320, 300), (360, 330), (400, 290), (440, 340)]])
        page.add_freetext_annot(pymupdf.Rect(500, 60, 760, 100), "A typed remark", fontsize=12)
        title = pymupdf.Widget()
        title.field_name = f"caption-{number}"
        title.field_type = pymupdf.PDF_WIDGET_TYPE_TEXT
        title.rect = pymupdf.Rect(300, 552, 600, 572)
        title.field_value = ""
        page.add_widget(title)
        keep = pymupdf.Widget()
        keep.field_name = f"keep-{number}"
        keep.field_type = pymupdf.PDF_WIDGET_TYPE_CHECKBOX
        keep.rect = pymupdf.Rect(620, 552, 640, 572)
        keep.field_value = False
        page.add_widget(keep)
    save(document, name)


def picture(name: str) -> None:
    packed = photograph(4000, 3000, 77)
    again = io.BytesIO()
    if name == "photo-12mp.png":
        Image.open(io.BytesIO(packed)).save(again, "PNG", compress_level=3)
    elif name == "photo-12mp.webp":
        Image.open(io.BytesIO(packed)).save(again, "WEBP", quality=85)
    elif name == "photo-12mp-rgba.png":
        fading = Image.open(io.BytesIO(packed)).convert("RGBA")
        fading.putalpha(Image.linear_gradient("L").resize(fading.size))
        fading.save(again, "PNG", compress_level=3)
    elif name == "drawing-12mp.png":
        drawing = Image.new("RGBA", (4000, 3000), (255, 255, 255, 0))
        pen = ImageDraw.Draw(drawing)
        for index in range(40):
            left, top = 80 * index, 60 * index
            pen.rectangle([left, top, left + 900, top + 500], fill=(30 * (index % 8), 90, 200 - 4 * index, 255 if index % 3 else 128))
        drawing.save(again, "PNG", compress_level=6)
    elif name == "screenshot-4k.png":
        screen = Image.new("RGB", (3840, 2160), (250, 250, 252))
        pen = ImageDraw.Draw(screen)
        for row in range(60):
            pen.rectangle([40, 30 + row * 35, 40 + (row * 97) % 3000 + 400, 50 + row * 35], fill=(40, 40, 60))
        screen.save(again, "PNG", compress_level=6)
    if again.tell():
        packed = again.getvalue()
    (target / name).write_bytes(packed)
    print(f"{name}: {len(packed) / 1_000_000:.2f} MB")


wanted = {
    "album-16.pdf": lambda: album("album-16.pdf", 16),
    "album-64.pdf": lambda: album("album-64.pdf", 64),
    "album-128.pdf": lambda: album("album-128.pdf", 128),
    "scan-64.pdf": lambda: scan("scan-64.pdf", 38),
    "fax-400.pdf": lambda: fax("fax-400.pdf", 400),
    "plan-a0.pdf": lambda: plan("plan-a0.pdf"),
    "text-5000.pdf": lambda: text("text-5000.pdf", 5000),
    # After album-64.pdf, which it is made of.
    "reviewed-64.pdf": lambda: reviewed("reviewed-64.pdf", "album-64.pdf"),
    **{name: (lambda name=name: picture(name)) for name in ["photo-12mp.jpg", "photo-12mp.png", "photo-12mp.webp", "photo-12mp-rgba.png", "drawing-12mp.png", "screenshot-4k.png"]},
}
for name, make in wanted.items():
    if not (target / name).exists():
        make()
