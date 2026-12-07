"""Writes the documents the drawing and text tools of the local engine are checked on.

    tests/.venv/Scripts/python scripts/make-render-samples.py [folder] [--only name ...]

The engine draws pages and reads their text with a young library, so what it makes is compared
with MuPDF on PDFs from programs that write PDF in different ways:

    mupdf-*        written with PyMuPDF: fonts every reader brings, fonts in the file, shapes,
                   pictures, annotations, form fields, layers, page boxes and rotations
    office-*       a text document, a workbook with a chart and a presentation, printed by LibreOffice
    chrome-*       web pages printed by Chromium: fonts of the system, gradients, SVG, many scripts
    gs-*           the examples that come with Ghostscript, and their PDFs
    *-linearized,  three of the above rewritten by qpdf: for fast web view, without object
    *-plain-objects, *-aes256, *-aes128, *-rc4, *-restricted
                   streams, and protected in four ways (the password to open them is "open-me")
    handmade-*     put together here, stream by stream: pictures in the encodings of scanners
                   and archives (fax, JBIG2, JPEG 2000), which none of the programs above writes

The folder (default tests/.tmp/render-samples) is not part of the repository: the documents are
made again whenever they are needed, and some come from examples under other licences. A file
"samples.json" lists what was written and what could not be.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

import pikepdf
import pymupdf
from PIL import Image, ImageDraw

PROJECT = Path(__file__).resolve().parents[1]


def other_programs() -> dict[str, str | None]:
    """LibreOffice, a Chromium browser and Ghostscript, where this computer has them.

    None of them is part of the project: more samples are written with those that are found -
    on the PATH, in their usual places, or where SOFFICE_PATH, CHROME_PATH and GHOSTSCRIPT_PATH say.
    """

    def first(candidates: list[str | None]) -> str | None:
        return next((candidate for candidate in candidates if candidate and Path(candidate).exists()), None)

    return {
        "soffice": first([os.environ.get("SOFFICE_PATH"), shutil.which("soffice"), shutil.which("libreoffice"), "C:/Program Files/LibreOffice/program/soffice.exe", "/usr/bin/soffice"]),
        "chrome": first(
            [
                os.environ.get("CHROME_PATH"),
                shutil.which("chromium"),
                shutil.which("chromium-browser"),
                shutil.which("google-chrome"),
                "C:/Program Files/Google/Chrome/Application/chrome.exe",
                "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            ]
        ),
        "ghostscript": first([os.environ.get("GHOSTSCRIPT_PATH"), shutil.which("gs"), shutil.which("gswin64c")]),
    }


A4 = pymupdf.paper_rect("a4")
LOREM = (
    "Quarterly revenue grew by twelve percent, driven by the new subscription plans and a strong "
    "holiday season. Operating costs stayed flat, so the margin improved for the third quarter "
    "in a row. The committee approved the proposal and asked for a follow-up report in March. "
)
PASSWORD = "open-me"


# --------------------------------------------------------------------------- pictures


def photo(width: int, height: int, seed: int) -> Image.Image:
    """Something with smooth colours and sharp edges, so that both blur and blocks would show."""
    image = Image.new("RGB", (width, height))
    pixels = image.load()
    for y in range(height):
        for x in range(width):
            pixels[x, y] = (
                int(127 + 127 * math.sin((x + seed * 13) / 37.0)),
                int(127 + 127 * math.sin((y + seed * 7) / 23.0)),
                int(127 + 127 * math.sin((x + y) / 51.0)),
            )
    draw = ImageDraw.Draw(image)
    draw.rectangle((width // 8, height // 8, width // 2, height // 2), outline=(255, 255, 255), width=3)
    draw.ellipse((width // 2, height // 3, width - 10, height - 10), fill=(250, 220, 40))
    draw.text((12, 12), f"photo {seed}", fill=(0, 0, 0))
    return image


def encoded(image: Image.Image, kind: str, **options) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format=kind, **options)
    return buffer.getvalue()


# --------------------------------------------------------------------------- written with PyMuPDF


def mupdf_text_fonts(path: Path) -> None:
    document = pymupdf.open()
    page = document.new_page(width=A4.width, height=A4.height)
    y = 60
    for name, label in [
        ("helv", "Helvetica"), ("hebo", "Helvetica Bold"), ("heit", "Helvetica Oblique"), ("hebi", "Helvetica Bold Oblique"),
        ("tiro", "Times Roman"), ("tibo", "Times Bold"), ("tiit", "Times Italic"), ("tibi", "Times Bold Italic"),
        ("cour", "Courier"), ("cobo", "Courier Bold"), ("coit", "Courier Oblique"), ("cobi", "Courier Bold Oblique"),
    ]:
        page.insert_text((50, y), f"{label}: The quick brown fox jumps over the lazy dog 0123456789", fontname=name, fontsize=11)
        y += 18
    page.insert_text((50, y + 10), "abcdefghijklmnopqrstuvwxyz", fontname="symb", fontsize=14)
    page.insert_text((50, y + 34), "abcdefghijklmnopqrstuvwxyz", fontname="zadb", fontsize=14)
    y += 70
    for size in (6, 8, 10, 14, 20, 32, 48):
        page.insert_text((50, y), f"Size {size}: Waffle AVATAR fi fl", fontname="tiro", fontsize=size, color=(0.1, 0.1, 0.5))
        y += size * 1.4 + 4
    page.insert_text((50, y + 20), "Accents: café naïve Zürich señor Ångström œuvre ß € £ ¥ © ® ™ … “quotes” – — •", fontname="helv", fontsize=12)
    page = document.new_page(width=A4.width, height=A4.height)
    page.insert_textbox(pymupdf.Rect(60, 60, 535, 300), LOREM * 3, fontname="tiro", fontsize=11, align=pymupdf.TEXT_ALIGN_JUSTIFY)
    page.insert_textbox(pymupdf.Rect(60, 320, 535, 480), LOREM * 2, fontname="helv", fontsize=10, align=pymupdf.TEXT_ALIGN_CENTER, color=(0.4, 0, 0))
    page.insert_textbox(pymupdf.Rect(60, 500, 535, 700), LOREM * 2, fontname="cour", fontsize=9, align=pymupdf.TEXT_ALIGN_RIGHT)
    document.save(path, garbage=3, deflate=True)


def mupdf_embedded_fonts(path: Path) -> None:
    document = pymupdf.open()
    page = document.new_page(width=A4.width, height=A4.height)
    fonts = {"sans": pymupdf.Font("notos"), "bold": pymupdf.Font("notosbo"), "italic": pymupdf.Font("notosit"), "cjk": pymupdf.Font("cjk")}
    writer = pymupdf.TextWriter(page.rect)
    y = 70
    for text, font, size in [
        ("Embedded Noto Sans: Grumpy wizards make toxic brew for the evil queen and jack.", "sans", 12),
        ("Bold: Sphinx of black quartz, judge my vow. 1234567890", "bold", 12),
        ("Italic: Pack my box with five dozen liquor jugs.", "italic", 12),
        ("Greek: Ξεσκεπάζω την ψυχοφθόρα βδελυγμία", "sans", 12),
        ("Cyrillic: Съешь же ещё этих мягких французских булок, да выпей чаю", "sans", 12),
        ("Polish and Czech: Zażółć gęślą jaźń. Příliš žluťoučký kůň úpěl ďábelské ódy.", "sans", 12),
        ("Vietnamese: Tôi có thể ăn thủy tinh mà không hại gì.", "sans", 12),
        ("Chinese: 我能吞下玻璃而不伤身体。 繁體中文也可以。", "cjk", 14),
        ("Japanese: 私はガラスを食べられます。それは私を傷つけません。", "cjk", 14),
        ("Korean: 나는 유리를 먹을 수 있어요. 그래도 아프지 않아요", "cjk", 14),
    ]:
        writer.append((50, y), text, font=fonts[font], fontsize=size)
        y += size * 2
    writer.write_text(page)
    second = pymupdf.TextWriter(page.rect)
    second.fill_textbox(pymupdf.Rect(50, y + 20, 545, y + 220), LOREM * 3, font=fonts["sans"], fontsize=10.5, align=pymupdf.TEXT_ALIGN_JUSTIFY)
    second.write_text(page)
    document.subset_fonts()
    document.save(path, garbage=3, deflate=True)


def mupdf_cjk_builtin(path: Path) -> None:
    """Chinese, Japanese and Korean text in fonts that are not in the file and need the
    character maps a reader has to bring."""
    document = pymupdf.open()
    page = document.new_page(width=A4.width, height=A4.height)
    page.insert_text((50, 70), "Latin text in Helvetica, above text in fonts the file does not hold.", fontname="helv", fontsize=11)
    page.insert_text((50, 110), "简体中文: 我能吞下玻璃而不伤身体", fontname="china-s", fontsize=14)
    page.insert_text((50, 140), "繁體中文: 我能吞下玻璃而不傷身體", fontname="china-t", fontsize=14)
    page.insert_text((50, 170), "日本語: 私はガラスを食べられます", fontname="japan", fontsize=14)
    page.insert_text((50, 200), "한국어: 나는 유리를 먹을 수 있어요", fontname="korea", fontsize=14)
    document.save(path, garbage=3, deflate=True)


def mupdf_columns_table(path: Path) -> None:
    document = pymupdf.open()
    page = document.new_page(width=A4.width, height=A4.height)
    page.insert_text((50, 60), "Two columns and a table", fontname="hebo", fontsize=20)
    page.insert_textbox(pymupdf.Rect(50, 80, 290, 380), "Left column. " + LOREM * 3, fontname="tiro", fontsize=10, align=pymupdf.TEXT_ALIGN_JUSTIFY)
    page.insert_textbox(pymupdf.Rect(310, 80, 545, 380), "Right column. " + LOREM * 3, fontname="tiro", fontsize=10, align=pymupdf.TEXT_ALIGN_JUSTIFY)
    rows = [["Item", "Quantity", "Unit price", "Total"], ["Paper A4", "12", "4.50", "54.00"], ["Toner", "3", "1,250.00", "3,750.00"], ["Staples", "40", "0.75", "30.00"], ["Sum", "", "", "3,834.00"]]
    left, top, widths, height = 50, 420, [200, 90, 100, 105], 22
    shape = page.new_shape()
    for row_index, row in enumerate(rows):
        x = left
        for column, cell in enumerate(row):
            rect = pymupdf.Rect(x, top + row_index * height, x + widths[column], top + (row_index + 1) * height)
            shape.draw_rect(rect)
            page.insert_text((x + 6 if column == 0 else rect.x1 - 6 - pymupdf.get_text_length(cell, "helv", 10), rect.y1 - 7), cell, fontname="hebo" if row_index == 0 else "helv", fontsize=10)
            x += widths[column]
    shape.finish(color=(0.3, 0.3, 0.3), width=0.6)
    shape.commit()
    page.insert_text((50, 800), "Footer on the left", fontname="helv", fontsize=8)
    page.insert_text((470, 800), "Page 1 of 1", fontname="helv", fontsize=8)
    document.save(path, garbage=3, deflate=True)


def mupdf_rotated_text(path: Path) -> None:
    document = pymupdf.open()
    page = document.new_page(width=A4.width, height=A4.height)
    page.insert_text((60, 60), "Upright heading", fontname="hebo", fontsize=16)
    for angle, point in [(90, (80, 400)), (180, (400, 120)), (270, (520, 150))]:
        page.insert_text(point, f"Turned by {angle} degrees: {LOREM[:48]}", fontname="helv", fontsize=11, rotate=angle)
    centre = pymupdf.Point(300, 500)
    for angle in (15, 45, 75, -30):
        page.insert_text(centre, f"   Slanted by {angle} degrees, a longer line of words", fontname="tiro", fontsize=12, morph=(centre, pymupdf.Matrix(angle)), color=(0.6, 0.1, 0.1))
    for rotation in (90, 180, 270):
        other = document.new_page(width=A4.width, height=A4.height)
        other.insert_text((60, 80), f"A page shown turned by {rotation} degrees", fontname="hebo", fontsize=16)
        other.insert_textbox(pymupdf.Rect(60, 100, 500, 300), LOREM * 2, fontname="tiro", fontsize=11)
        other.set_rotation(rotation)
    document.save(path, garbage=3, deflate=True)


def mupdf_shapes(path: Path) -> None:
    document = pymupdf.open()
    page = document.new_page(width=A4.width, height=A4.height)
    shape = page.new_shape()
    shape.draw_rect(pymupdf.Rect(50, 50, 200, 150))
    shape.finish(color=(0.8, 0, 0), fill=(1, 0.9, 0.6), width=3)
    shape.draw_circle((300, 100), 50)
    shape.finish(color=(0, 0.4, 0.8), fill=(0.6, 0.8, 1), width=1.5, dashes="[6 3] 0")
    shape.draw_bezier((380, 60), (420, 160), (480, 20), (540, 140))
    shape.finish(color=(0, 0.5, 0), width=4, lineCap=1)
    shape.draw_polyline([(60, 200), (120, 260), (180, 200), (240, 260), (300, 200)])
    shape.finish(color=(0.2, 0.2, 0.2), width=8, lineJoin=1, closePath=False)
    shape.draw_polyline([(320, 200), (380, 260), (440, 200), (500, 260)])
    shape.finish(color=(0.2, 0.2, 0.2), width=8, lineJoin=0, lineCap=2, closePath=False)
    # A star whose middle stays empty with the even-odd rule.
    points = [(300 + 90 * math.cos(math.radians(-90 + 144 * step)), 400 + 90 * math.sin(math.radians(-90 + 144 * step))) for step in range(5)]
    shape.draw_polyline(points + [points[0]])
    shape.finish(color=(0.5, 0, 0.5), fill=(0.9, 0.7, 0.9), width=1, even_odd=True)
    for index in range(6):
        shape.draw_rect(pymupdf.Rect(60 + index * 60, 560 + index * 12, 180 + index * 60, 680 + index * 12))
        shape.finish(color=None, fill=((index % 3) / 2, 0.3, 1 - (index % 3) / 2), fill_opacity=0.45)
    shape.draw_sector((450, 420), (520, 420), 250)
    shape.finish(color=(0, 0, 0), fill=(1, 0.5, 0), width=0.5, stroke_opacity=0.5)
    for index, width in enumerate((0.1, 0.25, 0.5, 1, 2, 4)):
        shape.draw_line((60, 720 + index * 12), (540, 722 + index * 12))
        shape.finish(color=(0, 0, 0), width=width)
    shape.commit()
    document.save(path, garbage=3, deflate=True)


def mupdf_images(path: Path) -> None:
    document = pymupdf.open()
    page = document.new_page(width=A4.width, height=A4.height)
    colour = photo(640, 480, 1)
    page.insert_image(pymupdf.Rect(40, 40, 290, 228), stream=encoded(colour, "JPEG", quality=85))
    page.insert_image(pymupdf.Rect(305, 40, 555, 228), stream=encoded(colour.convert("L"), "JPEG", quality=85))
    see_through = photo(320, 240, 2).convert("RGBA")
    alpha = Image.new("L", see_through.size, 0)
    ImageDraw.Draw(alpha).ellipse((10, 10, 310, 230), fill=200)
    see_through.putalpha(alpha)
    page.draw_rect(pymupdf.Rect(40, 250, 290, 438), color=None, fill=(0.2, 0.7, 0.3))
    page.insert_image(pymupdf.Rect(40, 250, 290, 438), stream=encoded(see_through, "PNG"))
    page.insert_image(pymupdf.Rect(305, 250, 555, 438), stream=encoded(colour.quantize(32), "PNG"))
    stencil = Image.new("1", (200, 120), 1)
    ImageDraw.Draw(stencil).text((10, 40), "one bit per pixel", fill=0)
    ImageDraw.Draw(stencil).line((0, 0, 199, 119), fill=0, width=2)
    page.insert_image(pymupdf.Rect(40, 460, 290, 610), stream=encoded(stencil, "PNG"))
    page.insert_image(pymupdf.Rect(305, 460, 555, 610), stream=encoded(photo(1600, 1200, 3), "JPEG", quality=80), rotate=90)
    page.insert_image(pymupdf.Rect(40, 630, 200, 800), stream=encoded(colour.convert("CMYK"), "JPEG", quality=85))
    page.insert_image(pymupdf.Rect(220, 630, 555, 800), stream=encoded(photo(64, 32, 4), "PNG"))
    document.save(path, garbage=3, deflate=True)


def mupdf_annotations(path: Path) -> None:
    document = pymupdf.open()
    page = document.new_page(width=A4.width, height=A4.height)
    page.insert_textbox(pymupdf.Rect(50, 50, 545, 200), LOREM * 2, fontname="tiro", fontsize=12)
    found = page.search_for("subscription plans")
    page.add_highlight_annot(found)
    page.add_underline_annot(page.search_for("holiday season"))
    page.add_strikeout_annot(page.search_for("stayed flat"))
    page.add_squiggly_annot(page.search_for("follow-up report"))
    page.add_text_annot((520, 60), "A note on the side")
    free = page.add_freetext_annot(pymupdf.Rect(50, 220, 300, 270), "Free text in a box", fontsize=12, text_color=(0, 0, 0.6), fill_color=(1, 1, 0.8))
    free.update()
    line = page.add_line_annot((60, 300), (300, 340))
    line.set_colors(stroke=(0.8, 0, 0))
    line.set_border(width=2)
    line.set_line_ends(pymupdf.PDF_ANNOT_LE_NONE, pymupdf.PDF_ANNOT_LE_CLOSED_ARROW)
    line.update()
    square = page.add_rect_annot(pymupdf.Rect(330, 290, 430, 350))
    square.set_colors(stroke=(0, 0.5, 0), fill=(0.8, 1, 0.8))
    square.update(opacity=0.6)
    circle = page.add_circle_annot(pymupdf.Rect(450, 290, 540, 350))
    circle.set_colors(stroke=(0, 0, 0.8))
    circle.set_border(width=3, dashes=[4, 2])
    circle.update()
    page.add_polygon_annot([(60, 380), (140, 370), (170, 430), (90, 450)]).update()
    page.add_polyline_annot([(200, 380), (260, 440), (320, 380), (380, 440)]).update()
    ink = page.add_ink_annot([[(60 + step * 6, 500 + 20 * math.sin(step / 3)) for step in range(60)]])
    ink.set_colors(stroke=(0.5, 0, 0.5))
    ink.set_border(width=2.5)
    ink.update()
    page.add_stamp_annot(pymupdf.Rect(400, 470, 540, 530), stamp=0)
    page.add_redact_annot(pymupdf.Rect(60, 560, 260, 580), text="redaction mark, not applied")
    page.add_caret_annot((300, 570))
    hidden = page.add_rect_annot(pymupdf.Rect(60, 600, 200, 660))
    hidden.set_colors(stroke=(1, 0, 0), fill=(1, 0, 0))
    hidden.update()
    hidden.set_flags(pymupdf.PDF_ANNOT_IS_HIDDEN)
    for kind, name, rect, value in [
        (pymupdf.PDF_WIDGET_TYPE_TEXT, "name", pymupdf.Rect(60, 690, 300, 712), "Ada Lovelace"),
        (pymupdf.PDF_WIDGET_TYPE_CHECKBOX, "agree", pymupdf.Rect(320, 690, 340, 710), True),
        (pymupdf.PDF_WIDGET_TYPE_COMBOBOX, "colour", pymupdf.Rect(360, 690, 540, 712), "green"),
    ]:
        widget = pymupdf.Widget()
        widget.field_type = kind
        widget.field_name = name
        widget.rect = rect
        widget.border_color = (0, 0, 0)
        widget.fill_color = (0.95, 0.95, 1)
        if kind == pymupdf.PDF_WIDGET_TYPE_COMBOBOX:
            widget.choice_values = ["red", "green", "blue"]
        widget.field_value = value
        page.add_widget(widget)
    document.save(path, garbage=3, deflate=True)


def mupdf_boxes_rotation(path: Path) -> None:
    document = pymupdf.open()
    for (width, height), rotation, crop in [
        ((842, 1191), 0, None), ((420, 595), 0, None), ((792, 612), 0, None), ((595, 842), 0, (40, 60, 500, 700)),
        ((595, 842), 90, (40, 60, 500, 700)), ((595, 842), 180, (100, 100, 400, 500)), ((612, 792), 270, (0, 200, 612, 792)), ((200, 200), 0, None),
    ]:
        page = document.new_page(width=width, height=height)
        page.draw_rect(pymupdf.Rect(5, 5, width - 5, height - 5), color=(0, 0, 0.7), width=2)
        page.draw_line((0, 0), (width, height), color=(0.7, 0, 0), width=1)
        page.insert_text((20, 40), f"{width} x {height}, rotation {rotation}, crop {crop}", fontname="helv", fontsize=11)
        page.insert_textbox(pymupdf.Rect(60, 80, width - 60, height - 60), LOREM * 2, fontname="tiro", fontsize=10)
        if crop:
            page.set_cropbox(pymupdf.Rect(crop))
        if rotation:
            page.set_rotation(rotation)
    document.save(path, garbage=3, deflate=True)


def mupdf_layers(path: Path) -> None:
    document = pymupdf.open()
    page = document.new_page(width=A4.width, height=A4.height)
    shown = document.add_ocg("Shown layer", on=True)
    hidden = document.add_ocg("Hidden layer", on=False)
    page.insert_text((60, 80), "Text outside every layer", fontname="helv", fontsize=14)
    page.insert_text((60, 120), "Text on the layer that is shown", fontname="helv", fontsize=14, oc=shown)
    page.insert_text((60, 160), "Text on the layer that is hidden", fontname="helv", fontsize=14, oc=hidden, color=(1, 0, 0))
    page.draw_rect(pymupdf.Rect(60, 200, 260, 300), color=(1, 0, 0), fill=(1, 0.8, 0.8), oc=hidden)
    page.draw_rect(pymupdf.Rect(300, 200, 500, 300), color=(0, 0.6, 0), fill=(0.8, 1, 0.8), oc=shown)
    document.save(path, garbage=3, deflate=True)


def mupdf_long(path: Path) -> None:
    document = pymupdf.open()
    for number in range(1, 41):
        page = document.new_page(width=A4.width, height=A4.height)
        page.insert_text((60, 70), f"Chapter {number}", fontname="hebo", fontsize=18)
        page.insert_textbox(pymupdf.Rect(60, 90, 535, 760), (f"Paragraph of page {number}. " + LOREM) * 9, fontname="tiro", fontsize=11, align=pymupdf.TEXT_ALIGN_JUSTIFY)
        page.insert_text((290, 810), str(number), fontname="helv", fontsize=9)
    document.save(path, garbage=3, deflate=True)


MUPDF = [mupdf_text_fonts, mupdf_embedded_fonts, mupdf_cjk_builtin, mupdf_columns_table, mupdf_rotated_text, mupdf_shapes, mupdf_images, mupdf_annotations, mupdf_boxes_rotation, mupdf_layers, mupdf_long]


# --------------------------------------------------------------------------- put together by hand
#
# Scanners and archives store pictures in encodings that none of the programs above writes: fax
# (CCITT group 3 and 4), JBIG2 and JPEG 2000. One page holds a picture in each of them, and in
# two older ones (LZW, run lengths), and a picture that is written into the page itself. The
# coded rows of the fax pictures come from libtiff and the JPEG 2000 files from OpenJPEG, both
# through Pillow; no encoder for JBIG2 is at hand, so the few lines such a coder needs are here.
# Whether a stream is valid is not decided here: MuPDF and the engine both have to show the
# picture that was coded.


def sheet(width: int, height: int, label: str, seed: int) -> Image.Image:
    """Black on white, one bit a pixel: what a scanned letter looks like to a fax coder."""
    image = Image.new("1", (width, height), 1)
    draw = ImageDraw.Draw(image)
    draw.rectangle((2, 2, width - 3, height - 3), outline=0, width=2)
    draw.text((12, 10), label, fill=0)
    for row in range(6):
        y = 34 + row * 14
        draw.line((12, y, width - 14 - (row * 37 + seed * 11) % 90, y), fill=0, width=1 + row % 2)
    draw.ellipse((width - 90, height - 80, width - 14, height - 12), outline=0, width=3)
    draw.line((12, height - 14, width - 100, height - 70), fill=0, width=2)
    # A patch of single pixels: what a coder of runs likes least.
    for y in range(height - 60, height - 20):
        for x in range(20, 80):
            if (x * 7 + y * 13 + seed) % 5 == 0:
                image.putpixel((x, y), 0)
    return image


def fax_rows(image: Image.Image, compression: str, black_is_one: bool) -> bytes:
    """The coded rows of a TIFF that Pillow (libtiff) writes in one strip.

    Pillow stores a picture of one bit a pixel with 0 for black. A fax coder does not care what
    a bit means; where black has to be 1 the negative of the picture is coded.
    """
    if black_is_one:
        image = Image.eval(image.convert("L"), lambda value: 255 - value).convert("1")
    buffer = io.BytesIO()
    image.save(buffer, format="TIFF", compression=compression, tiffinfo={278: image.height})
    buffer.seek(0)
    with Image.open(buffer) as written:
        offsets = written.tag_v2[273]
        counts = written.tag_v2[279]
        assert len(offsets) == 1, f"{len(offsets)} strips"
        assert written.tag_v2.get(266, 1) == 1, "bits are filled from the high end of a byte"
        assert written.tag_v2[262] == 1, "Pillow writes 0 for black"
    data = buffer.getvalue()
    return data[offsets[0] : offsets[0] + counts[0]]


# The probability states of the arithmetic coder of JBIG2 and JPEG 2000 (ITU-T T.88, table E.1):
# the estimate, the state after a likely symbol, after an unlikely one, and whether the two swap.
ARITHMETIC_STATES = [
    (0x5601, 1, 1, 1), (0x3401, 2, 6, 0), (0x1801, 3, 9, 0), (0x0AC1, 4, 12, 0), (0x0521, 5, 29, 0), (0x0221, 38, 33, 0),
    (0x5601, 7, 6, 1), (0x5401, 8, 14, 0), (0x4801, 9, 14, 0), (0x3801, 10, 14, 0), (0x3001, 11, 17, 0), (0x2401, 12, 18, 0),
    (0x1C01, 13, 20, 0), (0x1601, 29, 21, 0), (0x5601, 15, 14, 1), (0x5401, 16, 14, 0), (0x5101, 17, 15, 0), (0x4801, 18, 16, 0),
    (0x3801, 19, 17, 0), (0x3401, 20, 18, 0), (0x3001, 21, 19, 0), (0x2801, 22, 19, 0), (0x2401, 23, 20, 0), (0x2201, 24, 21, 0),
    (0x1C01, 25, 22, 0), (0x1801, 26, 23, 0), (0x1601, 27, 24, 0), (0x1401, 28, 25, 0), (0x1201, 29, 26, 0), (0x1101, 30, 27, 0),
    (0x0AC1, 31, 28, 0), (0x09C1, 32, 29, 0), (0x08A1, 33, 30, 0), (0x0521, 34, 31, 0), (0x0441, 35, 32, 0), (0x02A1, 36, 33, 0),
    (0x0221, 37, 34, 0), (0x0141, 38, 35, 0), (0x0111, 39, 36, 0), (0x0085, 40, 37, 0), (0x0049, 41, 38, 0), (0x0025, 42, 39, 0),
    (0x0015, 43, 40, 0), (0x0009, 44, 41, 0), (0x0005, 45, 42, 0), (0x0001, 45, 43, 0), (0x5601, 46, 46, 0),
]


class ArithmeticCoder:
    """The encoding side of the arithmetic coder of JBIG2 (ITU-T T.88, annex E)."""

    def __init__(self, contexts: int) -> None:
        self.state = [0] * contexts
        self.likely = [0] * contexts
        self.a = 0x8000
        self.c = 0
        self.ct = 12
        # The byte that is still open to a carry; nothing is written before the first one is complete.
        self.b = 0
        self.waiting = False
        self.out = bytearray()

    def _emit(self) -> None:
        if self.waiting:
            self.out.append(self.b)
        self.waiting = True

    def _byte_out(self) -> None:
        stuffed = self.b == 0xFF
        if not stuffed and self.c >= 0x8000000:
            self.b += 1
            if self.b == 0xFF:
                self.c &= 0x7FFFFFF
                stuffed = True
        self._emit()
        if stuffed:
            # After a byte of 0xFF only seven bits follow, so that no marker can appear by chance.
            self.b = (self.c >> 20) & 0xFF
            self.c &= 0xFFFFF
            self.ct = 7
        else:
            self.b = (self.c >> 19) & 0xFF
            self.c &= 0x7FFFF
            self.ct = 8

    def encode(self, context: int, bit: int) -> None:
        estimate, after_likely, after_unlikely, swap = ARITHMETIC_STATES[self.state[context]]
        self.a -= estimate
        if bit == self.likely[context]:
            if self.a & 0x8000:
                self.c += estimate
                return
            if self.a < estimate:
                self.a = estimate
            else:
                self.c += estimate
            self.state[context] = after_likely
        else:
            if self.a < estimate:
                self.c += estimate
            else:
                self.a = estimate
            if swap:
                self.likely[context] = 1 - self.likely[context]
            self.state[context] = after_unlikely
        while True:
            self.a <<= 1
            self.c <<= 1
            self.ct -= 1
            if self.ct == 0:
                self._byte_out()
            if self.a & 0x8000:
                return

    def finish(self) -> bytes:
        limit = self.c + self.a
        self.c |= 0xFFFF
        if self.c >= limit:
            self.c -= 0x8000
        for _ in range(2):
            self.c <<= self.ct
            self._byte_out()
        self.out.append(self.b)
        if self.b != 0xFF:
            self.out.append(0xFF)
        self.out.append(0xAC)
        return bytes(self.out)


def jbig2_arithmetic(image: Image.Image) -> bytes:
    """The pixels of a picture as a generic region of JBIG2: template 0, coded arithmetically. 1 is black."""
    width, height = image.size
    flat = image.convert("L").tobytes()
    rows = [[0 if value else 1 for value in flat[y * width : (y + 1) * width]] for y in range(height)]
    blank = [0] * width
    coder = ArithmeticCoder(1 << 16)
    for y in range(height):
        row = rows[y]
        above = rows[y - 1] if y >= 1 else blank
        above2 = rows[y - 2] if y >= 2 else blank
        for x in range(width):
            # The sixteen neighbours of template 0, its four movable ones at their usual places.
            context = 0
            for dx in (-4, -3, -2, -1):
                context = (context << 1) | (row[x + dx] if x + dx >= 0 else 0)
            for dx in (-3, -2, -1, 0, 1, 2, 3):
                context = (context << 1) | (above[x + dx] if 0 <= x + dx < width else 0)
            for dx in (-2, -1, 0, 1, 2):
                context = (context << 1) | (above2[x + dx] if 0 <= x + dx < width else 0)
            coder.encode(context, row[x])
    return coder.finish()


def jbig2_stream(image: Image.Image, mmr: bool) -> bytes:
    """What a PDF holds of a JBIG2 picture: the page information and one generic region."""

    def segment(number: int, kind: int, data: bytes) -> bytes:
        # its number, its kind, no segment it refers to, page 1, the length of its data
        return struct.pack(">IBBBI", number, kind, 0, 1, len(data)) + data

    width, height = image.size
    page = struct.pack(">IIIIBH", width, height, 0, 0, 0, 0)
    region = struct.pack(">IIIIB", width, height, 0, 0, 0)
    if mmr:
        body = region + bytes([0x01]) + fax_rows(image, "group4", True)
    else:
        body = region + bytes([0x00]) + struct.pack(">8b", 3, -1, -3, -1, 2, -2, -2, -2) + jbig2_arithmetic(image)
    return segment(0, 48, page) + segment(1, 38, body)


def lzw(data: bytes) -> bytes:
    """LZW as PDF and TIFF have it: codes of 9 to 12 bits, each width used one code early."""
    out = bytearray()
    pending = 0
    bits = 0

    def code(value: int, width: int) -> None:
        nonlocal pending, bits
        pending = (pending << width) | value
        bits += width
        while bits >= 8:
            bits -= 8
            out.append((pending >> bits) & 0xFF)
        pending &= (1 << bits) - 1

    table: dict[bytes, int] = {}
    width = 9
    following = 258
    code(256, width)
    word = b""
    for value in data:
        longer = word + bytes([value])
        if len(longer) == 1 or longer in table:
            word = longer
            continue
        code(table[word] if len(word) > 1 else word[0], width)
        table[longer] = following
        following += 1
        if following == (1 << width) and width < 12:
            width += 1
        elif following == 4095:
            code(256, width)
            table = {}
            width = 9
            following = 258
        word = bytes([value])
    if word:
        code(table[word] if len(word) > 1 else word[0], width)
    code(257, width)
    if bits:
        out.append((pending << (8 - bits)) & 0xFF)
    return bytes(out)


def run_lengths(data: bytes) -> bytes:
    out = bytearray()
    position = 0
    while position < len(data):
        run = 1
        while position + run < len(data) and run < 128 and data[position + run] == data[position]:
            run += 1
        if run >= 2:
            out += bytes([257 - run, data[position]])
            position += run
            continue
        start = position
        position += 1
        while position < len(data) and position - start < 128 and not (position + 1 < len(data) and data[position] == data[position + 1]):
            position += 1
        out += bytes([position - start - 1]) + data[start:position]
    out.append(128)
    return bytes(out)


def handmade_picture_encodings(path: Path) -> None:
    document = pikepdf.new()
    pictures: list[tuple[str, str, pikepdf.Stream]] = []

    def picture(name: str, how: str, data: bytes, size: tuple[int, int], **entries) -> None:
        stream = pikepdf.Stream(document, data)
        stream.Type = pikepdf.Name.XObject
        stream.Subtype = pikepdf.Name.Image
        stream.Width, stream.Height = size
        for key, value in entries.items():
            stream[f"/{key}"] = value
        pictures.append((name, how, stream))

    one_bit = {"ColorSpace": pikepdf.Name.DeviceGray, "BitsPerComponent": 1}
    size = (400, 260)

    # Fax. The first file says that 1 is black, the second leaves it at what PDF assumes.
    picture(
        "Fax, group 4", "CCITTFaxDecode, K -1, BlackIs1", fax_rows(sheet(*size, "fax, group 4", 1), "group4", False), size,
        **one_bit, Filter=pikepdf.Name.CCITTFaxDecode, DecodeParms=pikepdf.Dictionary(K=-1, Columns=size[0], Rows=size[1], BlackIs1=True),
    )
    picture(
        "Fax, group 3", "CCITTFaxDecode, K 0, EndOfLine", fax_rows(sheet(*size, "fax, group 3", 2), "group3", True), size,
        **one_bit, Filter=pikepdf.Name.CCITTFaxDecode, DecodeParms=pikepdf.Dictionary(K=0, Columns=size[0], Rows=size[1], EndOfLine=True),
    )
    # JBIG2: the two ways a region of pixels is coded, and the second one used as a stencil.
    picture("JBIG2, as fax rows", "JBIG2Decode, generic region, MMR", jbig2_stream(sheet(*size, "JBIG2, MMR", 3), True), size, **one_bit, Filter=pikepdf.Name.JBIG2Decode)
    picture("JBIG2, arithmetic", "JBIG2Decode, generic region, template 0", jbig2_stream(sheet(*size, "JBIG2, arithmetic", 4), False), size, **one_bit, Filter=pikepdf.Name.JBIG2Decode)
    picture("JBIG2 as a stencil, in blue", "JBIG2Decode, ImageMask", jbig2_stream(sheet(*size, "JBIG2 as a stencil", 5), False), size, ImageMask=True, BitsPerComponent=1, Filter=pikepdf.Name.JBIG2Decode)
    # JPEG 2000: once without loss, once with. The file itself says which colours it holds.
    buffer = io.BytesIO()
    photo(*size, 6).save(buffer, format="JPEG2000", no_jp2=False, irreversible=False)
    picture("JPEG 2000, colour", "JPXDecode, without loss", buffer.getvalue(), size, Filter=pikepdf.Name.JPXDecode)
    buffer = io.BytesIO()
    photo(*size, 7).convert("L").save(buffer, format="JPEG2000", no_jp2=False, irreversible=True, quality_mode="dB", quality_layers=[38])
    picture("JPEG 2000, grey", "JPXDecode, with loss", buffer.getvalue(), size, Filter=pikepdf.Name.JPXDecode)
    packed = photo(200, 130, 8)
    picture("LZW", "LZWDecode", lzw(packed.tobytes()), packed.size, ColorSpace=pikepdf.Name.DeviceRGB, BitsPerComponent=8, Filter=pikepdf.Name.LZWDecode)
    picture("Run lengths", "RunLengthDecode", run_lengths(sheet(*size, "run lengths", 9).convert("L").tobytes()), size, ColorSpace=pikepdf.Name.DeviceGray, BitsPerComponent=8, Filter=pikepdf.Name.RunLengthDecode)

    def literal(text: str) -> str:
        return "(" + text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)") + ")"

    resources = pikepdf.Dictionary(
        Font=pikepdf.Dictionary(F1=pikepdf.Dictionary(Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica, Encoding=pikepdf.Name.WinAnsiEncoding)),
        XObject=pikepdf.Dictionary(),
    )
    content = [f"BT /F1 13 Tf 40 790 Td {literal('Pictures in the encodings of scanners and archives')} Tj ET"]
    cell, gap, shown = 165, 10, 107.25

    def place(index: int) -> tuple[float, float]:
        return 40 + (index % 3) * (cell + gap), 760 - shown - (index // 3) * (shown + 36)

    def labels(x: float, y: float, name: str, how: str) -> None:
        content.append(f"BT /F1 8 Tf {x} {y - 10:.2f} Td {literal(name)} Tj ET")
        content.append(f"BT /F1 6.5 Tf {x} {y - 19:.2f} Td {literal(how)} Tj ET")

    for index, (name, how, stream) in enumerate(pictures):
        x, y = place(index)
        resources.XObject[f"/Im{index + 1}"] = stream
        paint = "0.1 0.2 0.8 rg " if stream.get("/ImageMask") else ""
        content.append(f"q {paint}{cell} 0 0 {shown} {x} {y:.2f} cm /Im{index + 1} Do Q")
        labels(x, y, name, how)

    # A picture written into the page itself: 16 x 16 grey levels, as hexadecimal digits.
    levels = bytes((x * 16 + y * 5) % 256 for y in range(16) for x in range(16))
    x, y = place(len(pictures))
    content.append(f"q {shown} 0 0 {shown} {x} {y:.2f} cm BI /W 16 /H 16 /BPC 8 /CS /G /F /AHx ID {levels.hex()}> EI Q")
    labels(x, y, "Inside the page itself", "inline image, ASCIIHexDecode")

    page = document.add_blank_page(page_size=(595, 842))
    page.Resources = resources
    page.Contents = pikepdf.Stream(document, "\n".join(content).encode("latin-1"))
    # Every stream stays as it was put together here: qpdf would otherwise unpack some of them and pack them again.
    document.save(path, compress_streams=False, stream_decode_level=pikepdf.StreamDecodeLevel.none, deterministic_id=True)


HANDMADE = [handmade_picture_encodings]


# --------------------------------------------------------------------------- printed by LibreOffice


def office_sources(folder: Path) -> list[Path]:
    import openpyxl
    from docx import Document
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Inches, Pt, RGBColor
    from openpyxl.chart import BarChart, LineChart, PieChart, Reference
    from openpyxl.styles import Font, PatternFill
    from pptx import Presentation
    from pptx.dml.color import RGBColor as SlideColor
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.util import Inches as SlideInches, Pt as SlidePt

    picture = folder / "picture.png"
    photo(480, 320, 5).save(picture)

    document = Document()
    document.add_heading("Annual report", level=0)
    document.add_heading("Summary", level=1)
    for _ in range(3):
        paragraph = document.add_paragraph(LOREM * 2)
        paragraph.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    styled = document.add_paragraph()
    styled.add_run("Bold, ").bold = True
    styled.add_run("italic, ").italic = True
    run = styled.add_run("large and coloured, ")
    run.font.size = Pt(18)
    run.font.color.rgb = RGBColor(0xC0, 0x20, 0x20)
    styled.add_run("underlined").underline = True
    for item in ("First point of a list", "Second point of a list", "Third point of a list"):
        document.add_paragraph(item, style="List Bullet")
    for item in ("Step one", "Step two"):
        document.add_paragraph(item, style="List Number")
    table = document.add_table(rows=1, cols=4)
    table.style = "Light Grid Accent 1"
    for cell, text in zip(table.rows[0].cells, ("Item", "Quantity", "Unit price", "Total")):
        cell.text = text
    for row in (("Paper A4", "12", "4.50", "54.00"), ("Toner", "3", "1,250.00", "3,750.00"), ("Staples", "40", "0.75", "30.00")):
        for cell, text in zip(table.add_row().cells, row):
            cell.text = text
    document.add_picture(str(picture), width=Inches(3.5))
    document.add_page_break()
    document.add_heading("Details", level=1)
    for _ in range(6):
        document.add_paragraph(LOREM * 3)
    document.sections[0].footer.paragraphs[0].text = "Paperloom sample - footer text"
    document.sections[0].header.paragraphs[0].text = "Header text of the sample"
    text_path = folder / "office-text.docx"
    document.save(text_path)

    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = "Sales"
    sheet.append(["Month", "North", "South", "East"])
    for index, month in enumerate(("Jan", "Feb", "Mar", "Apr", "May", "Jun")):
        sheet.append([month, 120 + index * 15, 90 + index * 22, 150 - index * 9])
    for cell in sheet[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="305496")
    values = Reference(sheet, min_col=2, max_col=4, min_row=1, max_row=7)
    labels = Reference(sheet, min_col=1, min_row=2, max_row=7)
    for chart, anchor, title in ((BarChart(), "F2", "Bars"), (LineChart(), "F20", "Lines")):
        chart.title = title
        chart.add_data(values, titles_from_data=True)
        chart.set_categories(labels)
        sheet.add_chart(chart, anchor)
    pie = PieChart()
    pie.title = "Share of the north"
    pie.add_data(Reference(sheet, min_col=2, min_row=1, max_row=7), titles_from_data=True)
    pie.set_categories(labels)
    sheet.add_chart(pie, "F38")
    sheet_path = folder / "office-sheet.xlsx"
    workbook.save(sheet_path)

    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[0])
    slide.shapes.title.text = "Paperloom sample slides"
    slide.placeholders[1].text = "Shapes, gradients and pictures"
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = "Shapes"
    for index, kind in enumerate((MSO_SHAPE.ROUNDED_RECTANGLE, MSO_SHAPE.OVAL, MSO_SHAPE.RIGHT_ARROW, MSO_SHAPE.STAR_5_POINT, MSO_SHAPE.HEART)):
        shape = slide.shapes.add_shape(kind, SlideInches(0.6 + index * 1.8), SlideInches(2), SlideInches(1.5), SlideInches(1.5))
        if index % 2:
            shape.fill.gradient()
            shape.fill.gradient_angle = 45
        else:
            shape.fill.solid()
            shape.fill.fore_color.rgb = SlideColor(40 + index * 40, 120, 200 - index * 30)
        shape.rotation = index * 12
        shape.text_frame.text = f"Shape {index + 1}"
    slide.shapes.add_picture(str(picture), SlideInches(1), SlideInches(4.2), height=SlideInches(2.6))
    box = slide.shapes.add_textbox(SlideInches(5.5), SlideInches(4.2), SlideInches(4), SlideInches(2.5))
    box.text_frame.word_wrap = True
    box.text_frame.text = LOREM
    box.text_frame.paragraphs[0].runs[0].font.size = SlidePt(16)
    slide_path = folder / "office-slides.pptx"
    presentation.save(slide_path)
    return [text_path, sheet_path, slide_path]


def printed_by_libreoffice(soffice: str, source: Path, target: Path) -> None:
    with tempfile.TemporaryDirectory() as profile, tempfile.TemporaryDirectory() as out:
        subprocess.run(
            [soffice, f"-env:UserInstallation={Path(profile).as_uri()}", "--headless", "--norestore", "--convert-to", "pdf", "--outdir", out, str(source)],
            check=True, capture_output=True, timeout=240,
        )
        shutil.move(str(Path(out) / (source.stem + ".pdf")), target)


# --------------------------------------------------------------------------- printed by Chromium

WEB_PAGES = {
    "chrome-article": """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>An article</title><style>
body { font: 11pt/1.5 Georgia, 'Times New Roman', serif; margin: 2cm; color: #222; }
h1 { font: bold 24pt 'Segoe UI', Arial, sans-serif; letter-spacing: 0.12em; }
h2 { font: 600 15pt 'Segoe UI', Arial, sans-serif; color: #235; border-bottom: 1px solid #99a; }
p { text-align: justify; } .columns { column-count: 2; column-gap: 1cm; }
code, pre { font: 9.5pt Consolas, 'Courier New', monospace; background: #eef; }
table { border-collapse: collapse; width: 100%; } td, th { border: 0.5pt solid #556; padding: 3pt 6pt; } tr:nth-child(even) { background: #eef2f8; }
td.number { text-align: right; } .spaced { word-spacing: 0.6em; } .caps { font-variant: small-caps; }
blockquote { border-left: 4px solid #c84; margin-left: 0; padding-left: 12px; font-style: italic; }
</style></head><body>
<h1>SPACED HEADING</h1>
<p>LOREM <a href="https://example.org/">A link in the text</a>, a word in <b>bold</b>, one in <i>italic</i>, x<sup>2</sup> and H<sub>2</sub>O. LOREM</p>
<h2>Two columns</h2><div class="columns"><p>LOREM LOREM</p><p>LOREM LOREM</p></div>
<h2>A list and a quotation</h2><ul><li>First point</li><li>Second point with <code>inline code</code></li><li>Third point</li></ul>
<blockquote>LOREM</blockquote>
<pre>for page in document:
    text = page.get_text()   # four spaces of indentation</pre>
<h2>A table</h2><table><tr><th>Item</th><th>Quantity</th><th>Unit price</th><th>Total</th></tr>
<tr><td>Paper A4</td><td class="number">12</td><td class="number">4.50</td><td class="number">54.00</td></tr>
<tr><td>Toner</td><td class="number">3</td><td class="number">1,250.00</td><td class="number">3,750.00</td></tr>
<tr><td>Staples</td><td class="number">40</td><td class="number">0.75</td><td class="number">30.00</td></tr></table>
<p class="spaced">Words with wide gaps between them.</p><p class="caps">Small capitals in a line of text.</p>
<p style="page-break-before: always">LOREM LOREM LOREM</p>
</body></html>""",
    "chrome-graphics": """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Graphics</title><style>
body { font: 11pt Arial, sans-serif; margin: 1.5cm; } .row { display: flex; gap: 12px; margin-bottom: 14px; }
.box { width: 150px; height: 100px; display: flex; align-items: center; justify-content: center; color: #fff; }
</style></head><body><h1>Gradients, shadows, transforms and SVG</h1>
<div class="row"><div class="box" style="background: linear-gradient(90deg, #c33, #36c)">linear</div>
<div class="box" style="background: radial-gradient(circle, #fc3, #a30)">radial</div>
<div class="box" style="background: conic-gradient(#3a6, #36c, #c3c, #3a6)">conic</div>
<div class="box" style="background: #258; border-radius: 30px; box-shadow: 6px 6px 10px rgba(0,0,0,.45)">shadow</div></div>
<div class="row"><div class="box" style="background: #2a7; transform: rotate(8deg)">rotated</div>
<div class="box" style="background: #a27; transform: skewX(-18deg)">skewed</div>
<div class="box" style="background: #f80; opacity: .45">opacity</div>
<div class="box" style="background: #06c; border: 4px dashed #000; color: #fff">dashed</div></div>
<div style="position: relative; height: 130px"><div class="box" style="position: absolute; left: 0; background: #e33"></div>
<div class="box" style="position: absolute; left: 80px; top: 30px; background: #3c3; mix-blend-mode: multiply">multiply</div>
<div class="box" style="position: absolute; left: 260px; background: #33e"></div>
<div class="box" style="position: absolute; left: 340px; top: 30px; background: #ee3; mix-blend-mode: screen; color: #000">screen</div></div>
<svg width="640" height="300" viewBox="0 0 640 300" xmlns="http://www.w3.org/2000/svg">
<defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#0af"/><stop offset="1" stop-color="#f0a"/></linearGradient>
<pattern id="p" width="16" height="16" patternUnits="userSpaceOnUse"><circle cx="8" cy="8" r="5" fill="#284"/></pattern>
<clipPath id="c"><circle cx="520" cy="80" r="60"/></clipPath>
<mask id="m"><rect width="640" height="300" fill="#000"/><ellipse cx="150" cy="220" rx="130" ry="50" fill="#fff"/></mask></defs>
<path d="M20 120 C 80 10, 160 10, 220 120 S 360 230, 420 120" fill="none" stroke="url(#g)" stroke-width="14" stroke-linecap="round"/>
<rect x="250" y="20" width="160" height="70" fill="url(#p)" stroke="#000"/>
<rect x="440" y="10" width="180" height="140" fill="#fa0" clip-path="url(#c)"/>
<rect x="0" y="160" width="320" height="130" fill="url(#g)" mask="url(#m)"/>
<polygon points="400,180 460,290 340,290" fill="#70c" fill-opacity="0.5" stroke="#000" stroke-dasharray="6 3"/>
<text x="470" y="250" font-size="26" font-family="Georgia" transform="rotate(-20 470 250)">SVG text</text></svg>
</body></html>""",
    "chrome-scripts": """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Scripts</title><style>
body { font: 13pt 'Segoe UI', Arial, sans-serif; margin: 2cm; line-height: 1.7; }</style></head><body>
<h1>The same sentence in many scripts</h1>
<p>English: I can eat glass and it does not hurt me.</p>
<p>Greek: Μπορώ να φάω σπασμένα γυαλιά χωρίς να πάθω τίποτα.</p>
<p>Russian: Я могу есть стекло, оно мне не вредит.</p>
<p dir="rtl">Hebrew: אני יכול לאכול זכוכית וזה לא מזיק לי.</p>
<p dir="rtl">Arabic: أنا قادر على أكل الزجاج و هذا لا يؤلمني.</p>
<p>Chinese: 我能吞下玻璃而不伤身体。</p>
<p>Japanese: 私はガラスを食べられます。それは私を傷つけません。</p>
<p>Korean: 나는 유리를 먹을 수 있어요. 그래도 아프지 않아요.</p>
<p>Thai: ฉันกินกระจกได้ แต่มันไม่ทำให้ฉันเจ็บ</p>
<p>Hindi: मैं काँच खा सकता हूँ और मुझे उससे कोई चोट नहीं पहुंचती.</p>
<p>Symbols: ← → ↑ ↓ ✓ ✗ ★ ☆ ∑ ∫ √ ∞ ≠ ≤ ≥ and emoji 😀 🚀 🌍</p>
</body></html>""",
}


def printed_by_chrome(chrome: str, markup: str, target: Path) -> None:
    with tempfile.TemporaryDirectory() as folder:
        page = Path(folder) / "page.html"
        page.write_text(markup.replace("LOREM", LOREM), encoding="utf-8")
        subprocess.run(
            [chrome, "--headless=new", "--disable-gpu", "--no-first-run", f"--user-data-dir={Path(folder) / 'profile'}", "--no-pdf-header-footer", f"--print-to-pdf={target}", page.as_uri()],
            check=True, capture_output=True, timeout=120,
        )


# --------------------------------------------------------------------------- written by Ghostscript


def written_by_ghostscript(ghostscript: str, source: Path, target: Path) -> None:
    command = [ghostscript, "-q", "-dBATCH", "-dNOPAUSE", "-dNOSAFER", "-sDEVICE=pdfwrite", "-dCompatibilityLevel=1.7"]
    if source.suffix == ".eps":
        command.append("-dEPSCrop")
    subprocess.run([*command, f"-sOutputFile={target}", str(source)], check=True, capture_output=True, timeout=180, cwd=source.parent)


# --------------------------------------------------------------------------- rewritten by qpdf


def rewritten(source: Path, folder: Path):
    """Yields each rewritten file, or the name it would have had and why it could not be made."""
    allow = pikepdf.Permissions(extract=False, modify_other=False)
    for suffix, options in [
        ("linearized", {"linearize": True}),
        ("plain-objects", {"object_stream_mode": pikepdf.ObjectStreamMode.disable, "compress_streams": False}),
        ("aes256", {"encryption": pikepdf.Encryption(user=PASSWORD, owner="owner-" + PASSWORD, R=6)}),
        ("aes128", {"encryption": pikepdf.Encryption(user=PASSWORD, owner="owner-" + PASSWORD, R=4, aes=True)}),
        ("rc4", {"encryption": pikepdf.Encryption(user=PASSWORD, owner="owner-" + PASSWORD, R=3, aes=False, metadata=False)}),
        ("restricted", {"encryption": pikepdf.Encryption(user="", owner="owner-" + PASSWORD, R=6, allow=allow)}),
    ]:
        target = folder / f"{source.stem}-{suffix}.pdf"
        try:
            with pikepdf.open(source) as pdf:
                pdf.save(target, **options)
            yield target, None
        except Exception as error:
            target.unlink(missing_ok=True)
            yield target, f"{type(error).__name__}: {str(error)[:300]}"


# --------------------------------------------------------------------------- everything


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", nargs="?", default=str(PROJECT / "tests" / ".tmp" / "render-samples"))
    parser.add_argument("--only", nargs="+", metavar="NAME", help="write these documents again into the folder as it is, e.g. handmade-picture-encodings (those that need no other program)")
    arguments = parser.parse_args()
    folder = Path(arguments.folder)
    written: list[dict] = []
    missed: list[dict] = []

    def attempt(name: str, writer: str, make) -> Path | None:
        target = folder / f"{name}.pdf"
        try:
            make(target)
            with pymupdf.open(target) as check:
                written.append({"file": target.name, "writer": writer, "pages": check.page_count, "bytes": target.stat().st_size})
            return target
        except Exception as error:  # one sample that cannot be made must not stop the others
            missed.append({"file": target.name, "writer": writer, "reason": f"{type(error).__name__}: {str(error)[:300]}"})
            target.unlink(missing_ok=True)
            return None

    by_this_script = [(make.__name__.replace("_", "-"), "PyMuPDF", make) for make in MUPDF] + [(make.__name__.replace("_", "-"), "this script, with pikepdf", make) for make in HANDMADE]

    if arguments.only:
        # The folder stays as it is; its list is kept and the entries of these documents are replaced.
        unknown = [name for name in arguments.only if name not in {entry[0] for entry in by_this_script}]
        if unknown:
            parser.error(f"not written by this script alone: {', '.join(unknown)}")
        listed = json.loads((folder / "samples.json").read_text(encoding="utf-8"))
        for name, writer, make in by_this_script:
            if name in arguments.only:
                attempt(name, writer, make)
        again = {entry["file"] for entry in written} | {entry["file"] for entry in missed}
        kept = [entry for entry in listed["written"] if entry["file"] not in again]
        (folder / "samples.json").write_text(json.dumps({"written": kept + written, "missed": [entry for entry in listed["missed"] if entry["file"] not in again] + missed}, indent=1), encoding="utf-8")
        print(f"{len(written)} of {len(kept) + len(written)} documents written again in {folder}")
        for entry in missed:
            print(f"not written: {entry['file']} ({entry['writer']}): {entry['reason']}")
        return 1 if missed else 0

    HOST_ENV = other_programs()

    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)

    for name, writer, make in by_this_script:
        attempt(name, writer, make)

    with tempfile.TemporaryDirectory() as work:
        if HOST_ENV["soffice"]:
            for source in office_sources(Path(work)):
                attempt(source.stem, "LibreOffice", lambda target, source=source: printed_by_libreoffice(HOST_ENV["soffice"], source, target))
        else:
            missed.append({"file": "office-*", "writer": "LibreOffice", "reason": "LibreOffice was not found"})

    if HOST_ENV["chrome"]:
        for name, markup in WEB_PAGES.items():
            attempt(name, "Chromium", lambda target, markup=markup: printed_by_chrome(HOST_ENV["chrome"], markup, target))
    else:
        missed.append({"file": "chrome-*", "writer": "Chromium", "reason": "no Chromium browser was found"})

    if HOST_ENV["ghostscript"]:
        examples = Path(HOST_ENV["ghostscript"]).resolve().parents[1] / "examples"
        for source in sorted(examples.glob("*.ps")) + sorted(examples.glob("*.eps")):
            attempt(f"gs-{source.stem}", "Ghostscript", lambda target, source=source: written_by_ghostscript(HOST_ENV["ghostscript"], source, target))
        for source in sorted(examples.glob("*.pdf")):
            attempt(f"gs-example-{source.stem}", "Ghostscript examples", lambda target, source=source: shutil.copyfile(source, target))
    else:
        missed.append({"file": "gs-*", "writer": "Ghostscript", "reason": "Ghostscript was not found"})

    for name in ("mupdf-text-fonts", "office-text", "chrome-article"):
        source = folder / f"{name}.pdf"
        if not source.exists():
            continue
        for target, problem in rewritten(source, folder):
            if problem:
                missed.append({"file": target.name, "writer": "qpdf", "reason": problem})
                continue
            # The file that only restricts what may be done with it opens without a password.
            needs_password = "aes" in target.name or "rc4" in target.name
            with pikepdf.open(target, password=PASSWORD if needs_password else "") as check:
                written.append({"file": target.name, "writer": "qpdf", "pages": len(check.pages), "bytes": target.stat().st_size, "password": PASSWORD if needs_password else None})

    (folder / "samples.json").write_text(json.dumps({"written": written, "missed": missed}, indent=1), encoding="utf-8")
    print(f"{len(written)} documents with {sum(entry['pages'] for entry in written)} pages in {folder}")
    for entry in missed:
        print(f"not written: {entry['file']} ({entry['writer']}): {entry['reason']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
