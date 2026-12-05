"""Large documents for measuring what the Office module takes (docs/18-phase-4a-verification.md, "Memory").

    engine/.venv/Scripts/python scripts/experiments/make-office-loads.py <folder>

Not part of the document set: these are written for their size - long text, many rows, many
slides, large photographs - and say nothing about how a page looks. They are written by
python-docx, openpyxl and python-pptx, development tools like the rest of this folder, and
`scripts/experiments/office-memory.mjs` converts them one by one, each in a module started for it.
"""

from __future__ import annotations

import io
import json
import random
import sys
from pathlib import Path

from docx import Document
from docx.shared import Mm
from openpyxl import Workbook
from PIL import Image
from pptx import Presentation
from pptx.util import Inches, Pt

WORDS = (
    "Paperloom keeps every document tidy while quarterly revenue grew by twelve percent and costs stayed flat "
    "the committee approved the proposal after a short discussion a follow up report is due in March seven wizards "
    "quickly jumped over the lazy brown fox shipping to the northern depots takes three working days"
).split()


def sentence(generator: random.Random, words: int) -> str:
    return " ".join(generator.choice(WORDS) for _ in range(words)).capitalize() + "."


def photograph(generator: random.Random, width: int, height: int) -> io.BytesIO:
    """A JPEG that packs as badly as a photograph: noise over a gradient."""
    noise = Image.frombytes("RGB", (width, height), generator.randbytes(width * height * 3))
    gradient = Image.linear_gradient("L").resize((width, height)).convert("RGB")
    stream = io.BytesIO()
    Image.blend(gradient, noise, 0.35).save(stream, "JPEG", quality=88)
    stream.seek(0)
    return stream


def word_text(folder: Path, pages: int) -> str:
    generator = random.Random(pages)
    document = Document()
    for section in document.sections:
        section.page_width, section.page_height = Mm(210), Mm(297)
    # About 45 lines of twelve words fill a page; a heading every few paragraphs.
    for index in range(pages * 9):
        if index % 12 == 0:
            document.add_heading(sentence(generator, 5), level=2)
        document.add_paragraph(sentence(generator, 60))
    name = f"load-word-text-{pages}.docx"
    document.save(folder / name)
    return name


def word_table(folder: Path, rows: int) -> str:
    generator = random.Random(rows)
    document = Document()
    table = document.add_table(rows=rows, cols=5)
    table.style = "Table Grid"
    for row in table.rows:
        for cell in row.cells:
            cell.text = sentence(generator, 4)
    name = f"load-word-table-{rows}.docx"
    document.save(folder / name)
    return name


def word_photographs(folder: Path, count: int) -> str:
    generator = random.Random(count)
    document = Document()
    for index in range(count):
        document.add_paragraph(sentence(generator, 20))
        document.add_picture(photograph(generator, 3000, 2000), width=Mm(150))
    name = f"load-word-photographs-{count}.docx"
    document.save(folder / name)
    return name


def excel_rows(folder: Path, rows: int) -> str:
    generator = random.Random(rows)
    workbook = Workbook(write_only=True)
    sheet = workbook.create_sheet("Rows")
    sheet.append(["Number", "Name", "Region", "Amount", "Share", "Day", "Remark", "Code"])
    for index in range(rows):
        sheet.append(
            [
                index + 1,
                sentence(generator, 2),
                generator.choice(["North", "South", "East", "West"]),
                round(generator.uniform(10, 99999), 2),
                round(generator.random(), 4),
                f"2026-{generator.randint(1, 12):02d}-{generator.randint(1, 28):02d}",
                sentence(generator, 3),
                f"{generator.randint(0, 99999):05d}",
            ]
        )
    name = f"load-excel-rows-{rows}.xlsx"
    workbook.save(folder / name)
    return name


def powerpoint_slides(folder: Path, slides: int, with_photographs: bool) -> str:
    generator = random.Random(slides)
    presentation = Presentation()
    for index in range(slides):
        slide = presentation.slides.add_slide(presentation.slide_layouts[1])
        slide.shapes.title.text = sentence(generator, 4)
        body = slide.placeholders[1].text_frame
        body.text = sentence(generator, 10)
        for _ in range(3):
            body.add_paragraph().text = sentence(generator, 9)
        if with_photographs and index % 2 == 0:
            slide.shapes.add_picture(photograph(generator, 2400, 1600), Inches(5.2), Inches(3.4), width=Inches(4))
        box = slide.shapes.add_textbox(Inches(0.5), Inches(6.6), Inches(4), Inches(0.5))
        box.text_frame.text = f"Slide {index + 1}"
        box.text_frame.paragraphs[0].runs[0].font.size = Pt(12)
    name = f"load-ppt-{'photographs' if with_photographs else 'text'}-{slides}.pptx"
    presentation.save(folder / name)
    return name


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    written = []
    for pages in (10, 50, 200, 500):
        written.append(word_text(folder, pages))
    for rows in (200, 1000):
        written.append(word_table(folder, rows))
    for count in (10, 40):
        written.append(word_photographs(folder, count))
    # A workbook takes far more than its file: 1,000 rows of eight cells are 64 kB as a file.
    for rows in (250, 1000, 2000, 4000):
        written.append(excel_rows(folder, rows))
    for slides in (20, 100, 300):
        written.append(powerpoint_slides(folder, slides, False))
    for slides in (20, 60):
        written.append(powerpoint_slides(folder, slides, True))
    (folder / "loads.json").write_text(json.dumps(written, indent=2) + "\n", encoding="utf-8", newline="\n")
    for name in written:
        print(f"{name}: {(folder / name).stat().st_size} bytes")


if __name__ == "__main__":
    main()
