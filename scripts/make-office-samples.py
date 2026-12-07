"""The documents the Office conversions are judged on (docs/17-phase-4-plan.md, section 5.1).

    tests/.venv/Scripts/python scripts/make-office-samples.py <folder>

Each document is there for one class of features and says so in `manifest.json`, which is written
beside the documents. They are written by python-docx, openpyxl and python-pptx - development
tools, not part of the product - and hold no real content. Every document says which paper it
is for, so that a difference in paper is a finding and not an accident of the libraries'
defaults: A4 for the Word documents, and Letter for the workbooks but one (see SHEET_PAPER).

What those libraries cannot write - footnotes, a table of contents, a text box, a picture that
text flows around, the values of formulas - is written by LibreOffice from a description in its
own flat format, or by passing a workbook through it once. LibreOffice is no part of the
project: where it is not found (--soffice <path>, SOFFICE_PATH, or the PATH) these documents
are left out, and the script says so.
"""

from __future__ import annotations

import base64
import datetime
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

from docx import Document
from docx.enum.section import WD_ORIENT, WD_SECTION
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_TAB_ALIGNMENT, WD_TAB_LEADER
from docx.opc.constants import RELATIONSHIP_TYPE
from docx.opc.packuri import PackURI
from docx.opc.part import Part
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Cm, Mm, Pt, RGBColor
from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, PieChart, Reference
from openpyxl.worksheet.pagebreak import Break
from openpyxl.formatting.rule import CellIsRule, ColorScaleRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.chart.xmlwriter import ChartXmlWriter
from pptx.dml.color import RGBColor as SlideColor
from pptx.enum.chart import XL_CHART_TYPE
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.oxml import parse_xml as slide_xml
from pptx.oxml.ns import nsdecls as slide_namespaces
from pptx.oxml.ns import qn as qn_slide
from pptx.util import Emu, Inches
from pptx.util import Pt as SlidePt

SENTENCES = [
    "Paperloom keeps every document tidy.",
    "Quarterly revenue grew by twelve percent while costs stayed flat.",
    "The committee approved the proposal after a short discussion.",
    "A follow-up report is due in March.",
    "Seven wizards quickly jumped over the lazy brown fox.",
    "Shipping to the northern depots takes three working days.",
]
MANIFEST: list[dict] = []
# Excel writes numbers and dates with the regional settings of the computer it runs on. On the
# development computer those are India's: digits grouped as 12,34,568, the parts of a date
# separated by a hyphen, a negative amount of the built-in format 37 with a minus. The
# converter writes them the way Excel does under the settings of the United States, as
# LibreOffice was asked to; the differences below are those settings and nothing else.
REGIONAL = "Excel wrote this with the regional settings of the development computer (India); under those of the United States it writes what the converter writes"
SOFFICE: Path | None = None


def by_libreoffice(source: Path, kind: str, folder: Path) -> Path | None:
    """`source` written again by LibreOffice as a file of `kind` in `folder`; None without LibreOffice."""
    if SOFFICE is None:
        return None
    profile = Path(tempfile.mkdtemp(prefix="paperloom-office-samples-"))
    try:
        subprocess.run(
            [str(SOFFICE), "--headless", "--invisible", "--norestore", "--nologo", "--nodefault", "--nolockcheck", "--nofirststartwizard", f"-env:UserInstallation={profile.as_uri()}", "--convert-to", kind, "--outdir", str(folder), str(source)],
            capture_output=True,
            timeout=300,
            check=False,
        )
    finally:
        shutil.rmtree(profile, ignore_errors=True)
    written = folder / f"{source.stem}.{kind.split(':')[0]}"
    return written if written.exists() else None


def text(count: int, start: int = 0) -> str:
    return " ".join(SENTENCES[(start + index) % len(SENTENCES)] for index in range(count))


def picture(kind: str, width: int = 640, height: int = 400) -> io.BytesIO:
    """A picture nobody could mistake for another: bars of colour, or a gradient like a photograph."""
    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)
    if kind == "bars":
        for index, colour in enumerate(["#1f4e79", "#c00000", "#70ad47", "#ffc000", "#7030a0"]):
            draw.rectangle([index * width // 5, 0, (index + 1) * width // 5, height], fill=colour)
        draw.rectangle([width // 4, height // 3, 3 * width // 4, 2 * height // 3], fill="white", outline="black", width=6)
    else:
        for x in range(width):
            for y in range(0, height, 4):
                draw.rectangle([x, y, x, y + 3], fill=(x * 255 // width, y * 255 // height, 160))
    stream = io.BytesIO()
    image.save(stream, "PNG" if kind == "bars" else "JPEG", quality=88)
    stream.seek(0)
    return stream


def note(name: str, family: str, feature: str, **expects) -> None:
    MANIFEST.append({"file": name, "family": family, "feature": feature, **expects})


# --------------------------------------------------------------------------- Word


def a4(document: Document) -> Document:
    for section in document.sections:
        section.page_width, section.page_height = Mm(210), Mm(297)
        section.left_margin = section.right_margin = Mm(25)
        section.top_margin = section.bottom_margin = Mm(25)
    return document


def word_text(folder: Path) -> None:
    document = a4(Document())
    document.add_heading("Character and paragraph formatting", level=1)
    paragraph = document.add_paragraph()
    for label, change in [
        ("Bold words. ", lambda run: setattr(run, "bold", True)),
        ("Italic words. ", lambda run: setattr(run, "italic", True)),
        ("Underlined words. ", lambda run: setattr(run, "underline", True)),
        ("Red words. ", lambda run: setattr(run.font.color, "rgb", RGBColor(0xC0, 0x00, 0x00))),
        ("Large words. ", lambda run: setattr(run.font, "size", Pt(20))),
        ("Small words. ", lambda run: setattr(run.font, "size", Pt(8))),
    ]:
        change(paragraph.add_run(label))
    formula = document.add_paragraph("Water is H")
    formula.add_run("2").font.subscript = True
    formula.add_run("O and the area is r")
    formula.add_run("2").font.superscript = True
    formula.add_run(" times pi.")
    document.add_heading("Alignment", level=2)
    for label, alignment in [("Left", WD_ALIGN_PARAGRAPH.LEFT), ("Centred", WD_ALIGN_PARAGRAPH.CENTER), ("Right", WD_ALIGN_PARAGRAPH.RIGHT), ("Justified", WD_ALIGN_PARAGRAPH.JUSTIFY)]:
        block = document.add_paragraph(f"{label}: {text(4)}")
        block.alignment = alignment
    document.add_heading("Indents and spacing", level=2)
    indented = document.add_paragraph(text(5, 2))
    indented.paragraph_format.left_indent = Cm(2)
    indented.paragraph_format.first_line_indent = Cm(1)
    indented.paragraph_format.space_after = Pt(18)
    spaced = document.add_paragraph(text(5, 3))
    spaced.paragraph_format.line_spacing = 1.5
    document.add_heading("Tabs", level=2)
    for line in ["Item\tQuantity\tPrice", "Paper\t12\t4.25", "Ink cartridges\t3\t19.90", "Staples\t140\t0.35"]:
        tabbed = document.add_paragraph(line)
        tabbed.paragraph_format.tab_stops.add_tab_stop(Cm(8), WD_TAB_ALIGNMENT.RIGHT)
        tabbed.paragraph_format.tab_stops.add_tab_stop(Cm(14), WD_TAB_ALIGNMENT.DECIMAL, WD_TAB_LEADER.DOTS)
    document.add_heading("A third level", level=3)
    document.add_paragraph(text(6, 1))
    document.save(folder / "word-text.docx")
    note("word-text.docx", "word", "character formatting, alignment, indents and spacing, tabs, three levels of headings", bold=True, italic=True)


def word_lists(folder: Path) -> None:
    document = a4(Document())
    document.add_heading("Lists", level=1)
    for index in range(4):
        document.add_paragraph(f"Bullet {index + 1}: {SENTENCES[index]}", style="List Bullet")
    document.add_paragraph("A nested bullet under the last one.", style="List Bullet 2")
    document.add_paragraph("And one more level down.", style="List Bullet 3")
    document.add_paragraph("Numbered steps:")
    for index in range(5):
        document.add_paragraph(f"Step: {SENTENCES[index]}", style="List Number")
    document.add_paragraph("A nested step.", style="List Number 2")
    document.save(folder / "word-lists.docx")
    note("word-lists.docx", "word", "bulleted and numbered lists, nested")


def shade(cell, colour: str) -> None:
    cell._tc.get_or_add_tcPr().append(parse_xml(f'<w:shd {nsdecls("w")} w:val="clear" w:color="auto" w:fill="{colour}"/>'))


def word_tables(folder: Path) -> None:
    document = a4(Document())
    document.add_heading("Tables", level=1)
    table = document.add_table(rows=5, cols=4, style="Table Grid")
    for column, label in enumerate(["Region", "First quarter", "Second quarter", "Change"]):
        cell = table.rows[0].cells[column]
        cell.text = label
        cell.paragraphs[0].runs[0].bold = True
        shade(cell, "BDD7EE")
    for row, (region, first, second, change) in enumerate([("North", "1,200", "1,350", "+12.5 %"), ("South", "980", "940", "-4.1 %"), ("East", "1,510", "1,720", "+13.9 %")], start=1):
        for column, value in enumerate([region, first, second, change]):
            table.rows[row].cells[column].text = value
    merged = table.rows[4].cells[0].merge(table.rows[4].cells[2])
    merged.text = "Total of the three regions"
    table.rows[4].cells[3].text = "+8.6 %"
    shade(table.rows[4].cells[3], "FFE699")
    document.add_paragraph(text(3))
    narrow = document.add_table(rows=3, cols=3, style="Table Grid")
    for row in range(3):
        for column in range(3):
            narrow.rows[row].cells[column].text = f"Row {row + 1}, column {column + 1}"
    narrow.rows[0].cells[0].merge(narrow.rows[1].cells[0]).text = "Two rows as one"
    document.save(folder / "word-tables.docx")
    note("word-tables.docx", "word", "tables: borders, shading, cells merged across columns and rows", fills=["BDD7EE", "FFE699"])


def word_long_table(folder: Path) -> None:
    document = a4(Document())
    document.add_heading("A table across pages", level=1)
    table = document.add_table(rows=1, cols=3, style="Table Grid")
    for column, label in enumerate(["Number", "Item", "Remark"]):
        table.rows[0].cells[column].text = label
    table.rows[0]._tr.get_or_add_trPr().append(OxmlElement("w:tblHeader"))
    for index in range(70):
        cells = table.add_row().cells
        cells[0].text = str(index + 1)
        cells[1].text = f"Item {index + 1}"
        cells[2].text = SENTENCES[index % len(SENTENCES)]
    document.save(folder / "word-long-table.docx")
    note("word-long-table.docx", "word", "a table of 70 rows across page breaks, with its first row repeated")


def word_pictures(folder: Path) -> None:
    document = a4(Document())
    document.add_heading("Pictures", level=1)
    document.add_paragraph(text(3))
    document.add_picture(picture("bars"), width=Cm(10))
    document.add_paragraph("A picture in a line of its own, ten centimetres wide.")
    document.add_picture(picture("photo"), width=Cm(6))
    document.add_paragraph(text(4, 2))
    centred = document.add_paragraph()
    centred.alignment = WD_ALIGN_PARAGRAPH.CENTER
    centred.add_run().add_picture(picture("bars", 300, 300), width=Cm(4))
    document.save(folder / "word-pictures.docx")
    note("word-pictures.docx", "word", "pictures in the text: a PNG, a JPEG, one centred", pictures=3)


def page_field(paragraph) -> None:
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), "PAGE")
    run = OxmlElement("w:r")
    shown = OxmlElement("w:t")
    shown.text = "1"
    run.append(shown)
    field.append(run)
    paragraph._p.append(field)


def word_header_footer(folder: Path) -> None:
    document = a4(Document())
    section = document.sections[0]
    section.header.paragraphs[0].text = "Annual report - confidential draft"
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    footer.add_run("Page ")
    page_field(footer)
    document.add_heading("Headers and footers", level=1)
    for index in range(14):
        document.add_paragraph(text(6, index))
    document.save(folder / "word-header-footer.docx")
    note("word-header-footer.docx", "word", "a header on every page and a footer with the page number", header="Annual report - confidential draft", footer="Page")


def word_sections(folder: Path) -> None:
    document = a4(Document())
    document.add_heading("Portrait first", level=1)
    document.add_paragraph(text(5))
    document.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
    document.add_paragraph("This paragraph starts the second page, after a page break.")
    wide = document.add_section(WD_SECTION.NEW_PAGE)
    wide.orientation = WD_ORIENT.LANDSCAPE
    wide.page_width, wide.page_height = Mm(297), Mm(210)
    document.add_heading("Then landscape", level=1)
    document.add_paragraph(text(8, 2))
    document.save(folder / "word-sections.docx")
    note("word-sections.docx", "word", "a page break, and a section in landscape after two in portrait", pages=3)


def word_fonts(folder: Path) -> None:
    document = a4(Document())
    document.add_heading("Fonts", level=1)
    for family in ["Arial", "Times New Roman", "Courier New", "Calibri", "Cambria", "Papyrus Fancy"]:
        for bold, italic in [(False, False), (True, False), (False, True)]:
            run = document.add_paragraph().add_run(f"{family}{' bold' if bold else ''}{' italic' if italic else ''}: {SENTENCES[4]}")
            run.font.name = family
            run.font.size = Pt(12)
            run.bold, run.italic = bold, italic
    document.save(folder / "word-fonts.docx")
    note("word-fonts.docx", "word", "the five families that have stand-ins, each regular, bold and italic, and a font nobody has", bold=True, italic=True)


def word_nested_table(folder: Path) -> None:
    document = a4(Document())
    document.add_heading("A table inside a table", level=1)
    outer = document.add_table(rows=2, cols=2, style="Table Grid")
    outer.rows[0].cells[0].text = "Outer cell with a sentence of its own."
    outer.rows[0].cells[1].text = "Beside it."
    outer.rows[1].cells[0].text = "Below, the cell to the right holds a table."
    inner = outer.rows[1].cells[1].add_table(rows=2, cols=2)
    inner.style = "Table Grid"
    for row in range(2):
        for column in range(2):
            inner.rows[row].cells[column].text = f"Inner {row + 1}.{column + 1}"
    document.add_paragraph(text(3))
    document.save(folder / "word-nested-table.docx")
    note("word-nested-table.docx", "word", "a table in a cell of another table")


def word_columns(folder: Path) -> None:
    document = a4(Document())
    document.add_heading("Two columns", level=1)
    for index in range(9):
        document.add_paragraph(text(5, index))
    columns = OxmlElement("w:cols")
    columns.set(qn("w:num"), "2")
    columns.set(qn("w:space"), "708")
    document.sections[0]._sectPr.append(columns)
    document.save(folder / "word-columns.docx")
    note("word-columns.docx", "word", "body text in two columns")


def word_first_page(folder: Path) -> None:
    document = a4(Document())
    section = document.sections[0]
    section.different_first_page_header_footer = True
    section.first_page_header.paragraphs[0].text = "Cover sheet - no running head"
    section.header.paragraphs[0].text = "Running head of the later pages"
    footer = section.footer.paragraphs[0]
    footer.add_run("Page ")
    page_field(footer)
    document.add_heading("A different first page", level=1)
    for index in range(16):
        document.add_paragraph(text(6, index))
    document.save(folder / "word-first-page.docx")
    note("word-first-page.docx", "word", "a header of its own on the first page, another on the pages after it", first_header="Cover sheet - no running head", later_header="Running head of the later pages")


def word_chart(folder: Path) -> None:
    """A chart in a document: the chart as python-pptx writes it, hung into the document by hand."""
    document = a4(Document())
    document.add_heading("A chart", level=1)
    document.add_paragraph(text(3))
    data = CategoryChartData()
    data.categories = ["North", "South", "East", "West"]
    data.add_series("This year", (120, 98, 151, 77))
    data.add_series("Last year", (101, 110, 133, 80))
    markup = ChartXmlWriter(XL_CHART_TYPE.COLUMN_CLUSTERED, data).xml
    part = Part(PackURI("/word/charts/chart1.xml"), "application/vnd.openxmlformats-officedocument.drawingml.chart+xml", markup.encode("utf-8"), document.part.package)
    relation = document.part.relate_to(part, RELATIONSHIP_TYPE.CHART)
    drawing = parse_xml(
        f'<w:drawing {nsdecls("w", "wp", "a", "r")} xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">'
        '<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="5400000" cy="3200000"/><wp:effectExtent l="0" t="0" r="0" b="0"/>'
        '<wp:docPr id="50" name="Chart 1"/><wp:cNvGraphicFramePr/>'
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">'
        f'<c:chart r:id="{relation}"/></a:graphicData></a:graphic></wp:inline></w:drawing>'
    )
    document.add_paragraph().add_run()._r.append(drawing)
    document.add_paragraph(text(3, 2))
    document.save(folder / "word-chart.docx")
    note("word-chart.docx", "word", "a column chart with two series between two paragraphs", chart=True)


def word_page_tops(folder: Path) -> None:
    """Six pages, each begun in another way: Word leaves another gap above the heading of each."""
    document = a4(Document())

    def page(title: str, **heading_format) -> None:
        heading = document.add_heading(title, level=1)
        for name, value in heading_format.items():
            setattr(heading.paragraph_format, name, value)
        document.add_paragraph(text(3))

    def section_mark():
        document.add_section(WD_SECTION.NEW_PAGE)
        return [paragraph for paragraph in document.paragraphs if paragraph._p.pPr is not None and paragraph._p.pPr.find(qn("w:sectPr")) is not None][-1]

    page("The first page of the document")
    section_mark()
    page("After a section break")
    section_mark().paragraph_format.space_after = Pt(0)
    page("After a section break with no space after it")
    mark = section_mark()
    paragraphs = document.paragraphs
    last_text = paragraphs[[paragraph._p for paragraph in paragraphs].index(mark._p) - 1]
    last_text._p.get_or_add_pPr().append(mark._p.pPr.find(qn("w:sectPr")))
    mark._p.getparent().remove(mark._p)
    page("After a section that ends in a paragraph of text")
    page("A heading that asks for a page break before itself", page_break_before=True)
    document.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
    page("After a page break in a paragraph of its own")
    document.save(folder / "word-page-tops.docx")
    note("word-page-tops.docx", "word", "six pages begun in six ways - sections, a page break before a heading, a page break of its own - and the gap above the heading of each", pages=6)


# --------------------------------------------------------------------------- Word, through LibreOffice

FLAT = """<?xml version="1.0" encoding="UTF-8"?>
<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.text">
 <office:automatic-styles>
  <style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="210mm" fo:page-height="297mm" fo:margin-top="25mm" fo:margin-bottom="25mm" fo:margin-left="25mm" fo:margin-right="25mm"/></style:page-layout>
  <style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style>
  <style:style style:name="Box" style:family="graphic"><style:graphic-properties draw:stroke="solid" svg:stroke-width="0.03cm" svg:stroke-color="#1f4e79" draw:fill="solid" draw:fill-color="#ddebf7" style:wrap="none" fo:padding="0.2cm"/></style:style>
  <style:style style:name="Shape" style:family="graphic"><style:graphic-properties draw:stroke="solid" svg:stroke-width="0.05cm" svg:stroke-color="#000000" draw:fill="solid" draw:fill-color="#70ad47" style:wrap="none"/></style:style>
  <style:style style:name="Front" style:family="graphic"><style:graphic-properties draw:stroke="solid" svg:stroke-width="0.05cm" svg:stroke-color="#000000" draw:fill="solid" draw:fill-color="#70ad47" style:wrap="run-through" style:run-through="foreground"/></style:style>
  <style:style style:name="Beside" style:family="graphic"><style:graphic-properties style:wrap="parallel" style:horizontal-pos="right" style:horizontal-rel="paragraph" style:vertical-pos="top" style:vertical-rel="paragraph" fo:margin-left="0.4cm" fo:margin-bottom="0.2cm"/></style:style>
  <style:style style:name="Cut" style:family="graphic"><style:graphic-properties style:wrap="none" fo:clip="rect(0cm, 1.2cm, 0cm, 1.2cm)"/></style:style>
 </office:automatic-styles>
 <office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles>
 <office:body><office:text>
BODY
 </office:text></office:body>
</office:document>
"""


def paragraphs(count: int, start: int = 0) -> str:
    return "\n".join(f"  <text:p>{text(5, start + index)}</text:p>" for index in range(count))


def flat_word(folder: Path, name: str, body: str, feature: str, **expects) -> None:
    with tempfile.TemporaryDirectory() as work:
        source = Path(work) / f"{name}.fodt"
        source.write_text(FLAT.replace("BODY", body), encoding="utf-8")
        written = by_libreoffice(source, "docx", folder)
    if written is None:
        print(f"{name}.docx: left out - it is written by LibreOffice, which was not found or did not write it")
        return
    note(f"{name}.docx", "word", feature, writtenBy="LibreOffice, from a description in its flat format", **expects)


def word_footnotes(folder: Path) -> None:
    def marked(number: int, words: str) -> str:
        return f'<text:note text:id="ftn{number}" text:note-class="footnote"><text:note-citation>{number}</text:note-citation><text:note-body><text:p>{words}</text:p></text:note-body></text:note>'

    body = (
        '  <text:h text:outline-level="1">Footnotes</text:h>\n'
        f"  <text:p>{SENTENCES[0]}{marked(1, 'The first note, at the foot of the page.')} {SENTENCES[1]}{marked(2, 'The second note, below the first.')}</text:p>\n"
        + paragraphs(3, 2)
        + f"\n  <text:p>{SENTENCES[3]}{marked(3, 'A third note, on the same page.')}</text:p>"
    )
    flat_word(folder, "word-footnotes", body, "three footnotes at the foot of a page", footer="The first note")


def word_boxes(folder: Path) -> None:
    body = (
        '  <text:h text:outline-level="1">A text box and two shapes</text:h>\n'
        + paragraphs(2)
        # A text box with text above and below it, in a paragraph of its own.
        + '\n  <text:p><draw:frame draw:name="Box" draw:style-name="Box" text:anchor-type="paragraph" svg:x="1cm" svg:y="0.2cm" svg:width="7cm" svg:height="2.2cm"><draw:text-box><text:p>Words in a box with a blue frame.</text:p></draw:text-box></draw:frame></text:p>\n'
        + paragraphs(1, 2)
        # Two shapes in front of the text, side by side; the empty paragraphs make room for them.
        + '\n  <text:p><draw:custom-shape draw:name="Rectangle" draw:style-name="Front" text:anchor-type="paragraph" svg:x="2cm" svg:y="0.6cm" svg:width="3cm" svg:height="2.2cm"><draw:enhanced-geometry draw:type="rectangle" svg:viewBox="0 0 21600 21600" draw:enhanced-path="M 0 0 L 21600 0 21600 21600 0 21600 0 0 Z N"/></draw:custom-shape>'
        '<draw:custom-shape draw:name="Ellipse" draw:style-name="Front" text:anchor-type="paragraph" svg:x="7cm" svg:y="0.6cm" svg:width="2.6cm" svg:height="2.2cm"><draw:enhanced-geometry draw:type="ellipse" svg:viewBox="0 0 21600 21600" draw:glue-points="10800 0 3163 3163 0 10800 3163 18437 10800 21600 18437 18437 21600 10800 18437 3163" draw:enhanced-path="U 10800 10800 10800 10800 0 360 Z N"/></draw:custom-shape></text:p>\n'
        '  <text:p/>\n  <text:p/>\n  <text:p/>\n  <text:p/>\n  <text:p/>\n  <text:p/>\n'
        + paragraphs(2, 3)
    )
    flat_word(folder, "word-boxes", body, "a text box with a frame and text above and below it, and a rectangle and an ellipse in front of the text", fills=["DDEBF7", "70AD47"])


def word_wrapped_picture(folder: Path) -> None:
    def embedded(kind: str) -> str:
        return base64.b64encode(picture(kind).getvalue()).decode("ascii")

    body = (
        '  <text:h text:outline-level="1">Pictures that text flows around, and a cropped one</text:h>\n'
        f'  <text:p><draw:frame draw:name="Beside" draw:style-name="Beside" text:anchor-type="paragraph" svg:width="6cm" svg:height="3.75cm"><draw:image><office:binary-data>{embedded("bars")}</office:binary-data></draw:image></draw:frame>{text(14)}</text:p>\n'
        + paragraphs(2, 3)
        + f'\n  <text:p><draw:frame draw:name="Cut" draw:style-name="Cut" text:anchor-type="as-char" svg:width="5cm" svg:height="4.6cm"><draw:image><office:binary-data>{embedded("photo")}</office:binary-data></draw:image></draw:frame></text:p>\n'
        + paragraphs(1, 5)
    )
    flat_word(folder, "word-wrapped-picture", body, "a picture at the right with text flowing around it, and a picture cropped at both sides", pictures=2)


def word_contents(folder: Path) -> None:
    chapters = ["First chapter", "Second chapter", "Third chapter"]
    listed = "\n".join(f"    <text:p>{chapter}<text:tab/>{index + 2}</text:p>" for index, chapter in enumerate(chapters))
    body = (
        '  <text:table-of-content text:name="Contents"><text:table-of-content-source text:outline-level="1"><text:index-title-template>Contents</text:index-title-template></text:table-of-content-source>\n'
        f'   <text:index-body><text:index-title text:name="Contents_Head"><text:p>Contents</text:p></text:index-title>\n{listed}\n   </text:index-body></text:table-of-content>\n'
        + "\n".join(f'  <text:h text:style-name="Break" text:outline-level="1">{chapter}</text:h>\n{paragraphs(4, index)}' for index, chapter in enumerate(chapters))
    )
    flat_word(folder, "word-contents", body, "a table of contents on the first page, and the three chapters it names on pages of their own", pages=4)


WORD_SHAPE = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape"
COMPATIBILITY = "http://schemas.openxmlformats.org/markup-compatibility/2006"


def word_text_box(words: list[str], number: int, left_cm: float, top_cm: float, width_cm: float, height_cm: float, wrap: str, fill: str, align: str | None = None):
    """A text box the way Word writes one: the drawing for programs that know it, with the
    insets a new text box has - a tenth of an inch at the sides, half of that above and below -
    and the older drawing beside it for those that do not."""
    width, height = int(width_cm * 360000), int(height_cm * 360000)
    content = "".join(f"<w:p><w:pPr><w:spacing w:after=\"0\"/></w:pPr><w:r><w:t>{line}</w:t></w:r></w:p>" for line in words)
    horizontal = f"<wp:align>{align}</wp:align>" if align else f"<wp:posOffset>{int(left_cm * 360000)}</wp:posOffset>"
    wrapping = {"topAndBottom": "<wp:wrapTopAndBottom/>", "square": '<wp:wrapSquare wrapText="bothSides"/>', "none": "<wp:wrapNone/>"}[wrap]
    older_wrap = {"topAndBottom": '<w10:wrap type="topAndBottom"/>', "square": '<w10:wrap type="square"/>', "none": ""}[wrap]
    older_left = "mso-position-horizontal:right;" if align == "right" else f"margin-left:{left_cm * 28.3465:.2f}pt;"
    return parse_xml(
        f'<w:r {nsdecls("w", "wp", "a")} xmlns:mc="{COMPATIBILITY}" xmlns:wps="{WORD_SHAPE}" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w10="urn:schemas-microsoft-com:office:word">'
        '<mc:AlternateContent><mc:Choice Requires="wps"><w:drawing>'
        f'<wp:anchor distT="45720" distB="45720" distL="114300" distR="114300" simplePos="0" relativeHeight="{251659264 + number}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">'
        f'<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column">{horizontal}</wp:positionH>'
        f'<wp:positionV relativeFrom="paragraph"><wp:posOffset>{int(top_cm * 360000)}</wp:posOffset></wp:positionV>'
        f'<wp:extent cx="{width}" cy="{height}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>{wrapping}'
        f'<wp:docPr id="{200 + number}" name="Text Box {number}"/><wp:cNvGraphicFramePr/>'
        f'<a:graphic><a:graphicData uri="{WORD_SHAPE}"><wps:wsp><wps:cNvSpPr txBox="1"/>'
        f'<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{width}" cy="{height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
        f'<a:solidFill><a:srgbClr val="{fill}"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="1F4E79"/></a:solidFill><a:miter lim="800000"/></a:ln></wps:spPr>'
        f"<wps:txbx><w:txbxContent>{content}</w:txbxContent></wps:txbx>"
        '<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="t" anchorCtr="0"><a:noAutofit/></wps:bodyPr>'
        "</wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>"
        '<mc:Fallback><w:pict><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>'
        f'<v:shape id="Text Box {number}" o:spid="_x0000_s{1025 + number}" type="#_x0000_t202" fillcolor="#{fill}" strokecolor="#1f4e79" '
        f'style="position:absolute;{older_left}margin-top:{top_cm * 28.3465:.2f}pt;width:{width_cm * 28.3465:.2f}pt;height:{height_cm * 28.3465:.2f}pt;z-index:{251659264 + number};visibility:visible;mso-wrap-style:square;'
        'mso-wrap-distance-left:9pt;mso-wrap-distance-top:3.6pt;mso-wrap-distance-right:9pt;mso-wrap-distance-bottom:3.6pt;mso-position-horizontal-relative:text;mso-position-vertical:absolute;mso-position-vertical-relative:text;v-text-anchor:top">'
        f"<v:textbox><w:txbxContent>{content}</w:txbxContent></v:textbox>{older_wrap}</v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>"
    )


def word_text_boxes(folder: Path) -> None:
    """Text boxes as Word writes them, in the three ways a box stands among text."""
    document = a4(Document())
    document.add_heading("Text boxes", level=1)
    document.add_paragraph(text(4))
    # Text above and below it: the paragraph it hangs on holds nothing else.
    document.add_paragraph()._p.append(word_text_box(["A box with text above and below it.", "Its second line."], 1, 1.0, 0.3, 7.0, 1.6, "topAndBottom", "DDEBF7"))
    document.add_paragraph(text(3, 2))
    # Text beside it: at the right edge of a long paragraph.
    beside = document.add_paragraph()
    beside._p.append(word_text_box(["A box at the right,", "with the text of its", "paragraph beside it."], 2, 0.0, 0.1, 5.0, 2.4, "square", "FFF2CC", align="right"))
    beside.add_run(text(12, 1))
    document.add_paragraph(text(3, 4))
    # In front of the text, where empty paragraphs leave room for it.
    document.add_paragraph()._p.append(word_text_box(["A box in front of the text."], 3, 2.0, 0.4, 6.0, 1.2, "none", "E2EFDA"))
    for _ in range(4):
        document.add_paragraph()
    document.add_paragraph(text(3, 5))
    document.save(folder / "word-text-boxes.docx")
    note(
        "word-text-boxes.docx",
        "word",
        "three text boxes as Word writes them: one with text above and below it, one with text beside it, one in front of the text",
        fills=["DDEBF7", "FFF2CC", "E2EFDA"],
    )


# --------------------------------------------------------------------------- Excel


# The paper of the workbooks. Excel prints a sheet on the paper its printer holds when the
# sheet's own is A4 and the printer's is Letter, or the other way round, and makes everything
# smaller to fit ("Scale content for A4 or 8.5 x 11 paper sizes"). What Excel itself prints
# (scripts/experiments/office-reference-microsoft.ps1) is therefore a reference only for sheets
# on the printer's paper, and the printer of the development computer holds Letter. One
# workbook, excel-sheets, stays on A4 so that the paper of a sheet is still looked at.
SHEET_PAPER = "letter"


def sheet_paper(sheet, landscape: bool = False, paper: str = SHEET_PAPER) -> None:
    sheet.page_setup.paperSize = sheet.PAPERSIZE_A4 if paper == "a4" else sheet.PAPERSIZE_LETTER
    sheet.page_setup.orientation = "landscape" if landscape else "portrait"


def excel_numbers(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Numbers"
    sheet_paper(sheet)
    sheet.append(["Format", "Value"])
    rows = [
        ("Whole number", 1234, "0"),
        ("Two decimals", 1234.5678, "0.00"),
        ("Thousands", 1234567.891, "#,##0"),
        ("Thousands and decimals", 1234567.891, "#,##0.00"),
        ("Percent", 0.1234, "0.0%"),
        ("Currency", 1234.5, '"$"#,##0.00'),
        ("Negative in brackets", -1234.5, "#,##0.00;(#,##0.00)"),
        ("Scientific", 0.000012345, "0.00E+00"),
        ("Scientific, large", 602214076000000000000000, "0.000E+00"),
        ("Fraction", 0.375, "# ?/?"),
        ("Leading zeros", 42, "00000"),
        ("Date, ISO", datetime.date(2026, 3, 9), "yyyy-mm-dd"),
        ("Date, day first", datetime.date(2026, 3, 9), "dd/mm/yyyy"),
        ("Date, month as a word", datetime.date(2026, 3, 9), "d mmmm yyyy"),
        ("Date, short month", datetime.date(2026, 12, 24), "dd-mmm-yy"),
        ("Time", datetime.time(14, 5, 30), "hh:mm:ss"),
        ("Time, twelve hours", datetime.time(14, 5), "h:mm AM/PM"),
        ("Date and time", datetime.datetime(2026, 3, 9, 14, 5), "yyyy-mm-dd hh:mm"),
        ("Text that looks like a number", "00123", "@"),
    ]
    for label, value, number_format in rows:
        sheet.append([label, value])
        sheet.cell(row=sheet.max_row, column=2).number_format = number_format
    sheet.column_dimensions["A"].width = 30
    sheet.column_dimensions["B"].width = 24
    workbook.save(folder / "excel-numbers.xlsx")
    note(
        "excel-numbers.xlsx",
        "excel",
        "number, date and time formats",
        exact_cells=True,
        accepted=[
            {"reference": "02:05", "ours": "2:05", "why": "Excel writes the hour of h:mm AM/PM without a zero in front; LibreOffice writes one"},
            {"reference": "12,34,568", "ours": "1,234,568", "why": REGIONAL},
            {"reference": "12,34,567.89", "ours": "1,234,567.89", "why": REGIONAL},
            {"reference": "09-03-2026", "ours": "09/03/2026", "why": REGIONAL},
        ],
    )


def excel_formatting(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Formatting"
    sheet_paper(sheet)
    thin = Side(style="thin", color="000000")
    thick = Side(style="thick", color="C00000")
    sheet.merge_cells("A1:D1")
    sheet["A1"] = "A title across four columns"
    sheet["A1"].font = Font(name="Arial", size=16, bold=True, color="FFFFFF")
    sheet["A1"].fill = PatternFill("solid", fgColor="1F4E79")
    sheet["A1"].alignment = Alignment(horizontal="center", vertical="center")
    sheet.row_dimensions[1].height = 34
    for column, (label, width) in enumerate([("Narrow", 8), ("Usual", 14), ("Wide", 28), ("Wrapped", 16)], start=1):
        cell = sheet.cell(row=2, column=column, value=label)
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="BDD7EE")
        cell.border = Border(left=thin, right=thin, top=thin, bottom=thin)
        sheet.column_dimensions[chr(64 + column)].width = width
    for row in range(3, 9):
        sheet.cell(row=row, column=1, value=row - 2).alignment = Alignment(horizontal="center")
        sheet.cell(row=row, column=2, value=f"Item {row - 2}").font = Font(italic=row % 2 == 0)
        sheet.cell(row=row, column=3, value=f"At the right, remark {row - 2}").alignment = Alignment(horizontal="right")
        wrapped = sheet.cell(row=row, column=4, value=text(2, row))
        wrapped.alignment = Alignment(wrap_text=True, vertical="top")
        for column in range(1, 5):
            sheet.cell(row=row, column=column).border = Border(left=thin, right=thin, top=thin, bottom=thin)
    sheet["B10"] = "A thick red frame"
    sheet["B10"].border = Border(left=thick, right=thick, top=thick, bottom=thick)
    sheet["C10"] = "Yellow ground"
    sheet["C10"].fill = PatternFill("solid", fgColor="FFE699")
    sheet.row_dimensions[12].height = 48
    sheet["A12"] = "A tall row"
    workbook.save(folder / "excel-formatting.xlsx")
    note("excel-formatting.xlsx", "excel", "fonts, fills, borders, alignment, wrapped text, merged cells, column widths and row heights", fills=["1F4E79", "BDD7EE", "FFE699"])


def excel_sheets(folder: Path) -> None:
    workbook = Workbook()
    first = workbook.active
    first.title = "Summary"
    for name in ["Details", "Hidden notes", "Appendix"]:
        workbook.create_sheet(name)
    for sheet in workbook.worksheets:
        sheet_paper(sheet, paper="a4")
        sheet["A1"] = f"This is the sheet called {sheet.title}"
        for row in range(2, 8):
            sheet.cell(row=row, column=1, value=f"{sheet.title} line {row - 1}")
            sheet.cell(row=row, column=2, value=row * 11)
        sheet.column_dimensions["A"].width = 34
    workbook["Hidden notes"].sheet_state = "hidden"
    workbook.save(folder / "excel-sheets.xlsx")
    note("excel-sheets.xlsx", "excel", "three sheets on A4 that are printed and one that is hidden", pages=3, absent="Hidden notes line", paper="a4")


def excel_wide(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Wide"
    sheet_paper(sheet)
    for column in range(1, 25):
        sheet.cell(row=1, column=column, value=f"Column {column}").font = Font(bold=True)
    for row in range(2, 70):
        for column in range(1, 25):
            sheet.cell(row=row, column=column, value=row * column)
    workbook.save(folder / "excel-wide.xlsx")
    note("excel-wide.xlsx", "excel", "a sheet of 24 columns and 69 rows that spills over pages")


def excel_print(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Print setup"
    sheet_paper(sheet, landscape=True)
    for column in range(1, 15):
        sheet.cell(row=1, column=column, value=f"Field {column}").font = Font(bold=True)
    for row in range(2, 90):
        for column in range(1, 15):
            sheet.cell(row=row, column=column, value=f"r{row}c{column}")
    sheet.print_title_rows = "1:1"
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    workbook.save(folder / "excel-print.xlsx")
    note("excel-print.xlsx", "excel", "landscape, fitted to the width of a page, the first row repeated on every page", header="Field 1")


def chart_sheet(workbook: Workbook, title: str, kind) -> None:
    """A sheet with four numbers and a chart of them beside them."""
    sheet = workbook.active if workbook.active.max_row == 1 and workbook.active["A1"].value is None else workbook.create_sheet()
    sheet.title = title
    sheet_paper(sheet)
    sheet.append(["Region", "Sales"])
    for region, sales in [("North", 120), ("South", 98), ("East", 151), ("West", 77)]:
        sheet.append([region, sales])
    chart = kind()
    chart.title = f"Sales by region, {title.lower()}"
    chart.add_data(Reference(sheet, min_col=2, min_row=2, max_row=5), titles_from_data=False)
    chart.set_categories(Reference(sheet, min_col=1, min_row=2, max_row=5))
    # Narrow enough to stand on the page beside its numbers in every program.
    chart.width, chart.height = 10, 6.5
    sheet.add_chart(chart, "D2")


def excel_chart(folder: Path) -> None:
    """Charts as a spreadsheet program saves them - with the numbers they draw kept beside the
    references to the cells. openpyxl writes the references alone, so the workbook is saved
    once more by LibreOffice."""
    workbook = Workbook()
    chart_sheet(workbook, "Columns", BarChart)
    chart_sheet(workbook, "Lines", LineChart)
    chart_sheet(workbook, "Pie", PieChart)
    with tempfile.TemporaryDirectory() as work:
        source = Path(work) / "excel-chart.xlsx"
        workbook.save(source)
        written = by_libreoffice(source, "xlsx:Calc MS Excel 2007 XML", folder)
    if written is None:
        print("excel-chart.xlsx: left out - LibreOffice gives its charts their numbers, and it was not found or did not write it")
        return
    note(
        "excel-chart.xlsx",
        "excel",
        "three charts beside their numbers - columns, lines, a pie - each on a sheet of its own",
        chart=True,
        pages=3,
        writtenBy="openpyxl, then saved again by LibreOffice so that every chart holds the numbers it draws",
    )


def excel_chart_without_numbers(folder: Path) -> None:
    """A chart as openpyxl leaves it: references to cells, and none of their numbers."""
    workbook = Workbook()
    chart_sheet(workbook, "Columns", BarChart)
    workbook.save(folder / "excel-chart-bare.xlsx")
    note("excel-chart-bare.xlsx", "excel", "a chart saved without the numbers it draws, as some programs that write workbooks leave it", chart=True)


def excel_conditional(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Rules"
    sheet_paper(sheet)
    sheet.append(["Month", "Score", "Trend"])
    for index, score in enumerate([12, 48, 73, 91, 35, 66, 80, 5, 57, 99]):
        sheet.append([f"Month {index + 1}", score, score])
    sheet.conditional_formatting.add("B2:B11", CellIsRule(operator="greaterThan", formula=["60"], fill=PatternFill("solid", bgColor="C6EFCE", fgColor="C6EFCE")))
    sheet.conditional_formatting.add("C2:C11", ColorScaleRule(start_type="min", start_color="F8696B", end_type="max", end_color="63BE7B"))
    workbook.save(folder / "excel-conditional.xlsx")
    note("excel-conditional.xlsx", "excel", "conditional formatting: a rule that fills cells above a value, and a scale of colours")


ACCOUNTING = '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)'


def excel_numbers_more(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "More numbers"
    sheet_paper(sheet)
    sheet.append(["Format", "Value"])
    rows = [
        ("Scientific, zero", 0, "0.00E+00"),
        ("Scientific, one", 1, "0.00E+00"),
        ("Scientific, negative", -1234.5, "0.00E+00"),
        ("Scientific, small and negative", -0.00098765, "0.00E+00"),
        ("Scientific, rounds up to the next power", 9.995, "0.00E+00"),
        ("Scientific, one decimal", 12345.678, "0.0E+00"),
        ("Scientific, no decimals", 12345.678, "0E+00"),
        ("Scientific, four decimals", 299792458, "0.0000E+00"),
        ("Scientific, a short exponent", 0.00012, "0.0E+0"),
        ("Scientific, very large", 1.5e100, "0.00E+00"),
        ("Scientific, very small", 2.5e-100, "0.00E+00"),
        ("Scientific, a sign only below one", 1234.5, "0.00E-00"),
        ("Engineering", 12345.678, "##0.0E+0"),
        ("Engineering, small", 0.00012, "##0.0E+0"),
        ("Leading zeros, five places", 7, "00000"),
        ("Leading zeros, a longer number", 1234567, "00000"),
        ("Leading zeros, zero", 0, "000"),
        ("Leading zeros, negative", -5, "000"),
        ("Leading zeros and decimals", 3.5, "000.00"),
        ("Leading zeros with thousands", 42, "0,000"),
        ("An invoice number", 815, '"INV-"00000'),
        ("A social security number", 123456789, "000-00-0000"),
        ("A postal code and four more", 123456789, "00000-0000"),
        ("A telephone number", 5551234567, "(000) 000-0000"),
        ("A part number", 1234567, "00-000-00"),
        ("A short number in a long pattern", 42, "000-00-0000"),
        ("Morning, twelve hours", datetime.time(9, 30), "h:mm AM/PM"),
        ("Hours beyond a day", datetime.timedelta(hours=36, minutes=15), "[h]:mm"),
        ("Minutes beyond an hour", datetime.timedelta(minutes=135, seconds=30), "[mm]:ss"),
        ("Seconds in all", datetime.timedelta(minutes=2, seconds=5), "[s]"),
        ("Minutes and seconds", datetime.time(0, 7, 9), "mm:ss"),
        ("Weekday and a long date", datetime.date(2026, 3, 9), "dddd, d mmmm yyyy"),
        ("Month and year", datetime.date(2026, 3, 9), "mmm-yy"),
        ("Weekday, short", datetime.date(2026, 3, 9), "ddd"),
        ("Thousands as K", 1234567, '#,##0,"K"'),
        ("Millions as M", 1234567890, '0.0,,"M"'),
        ("Fraction, eighths", 2.625, "# ?/8"),
        ("Fraction, two digits", 0.3125, "# ??/??"),
        ("Fraction, sixteenths", 1.4375, "# ??/16"),
        ("Fraction, halves", 2.5, "# ?/2"),
        ("Percent, whole", 0.075, "0%"),
        ("Negative with its own section", -1234.5, "#,##0.00;[Red]-#,##0.00"),
        ("Accounting", 1234.5, ACCOUNTING),
        ("Accounting, negative", -1234.5, ACCOUNTING),
        ("Accounting, nothing", 0, ACCOUNTING),
        ("Zero as a dash", 0, '#,##0;-#,##0;"-"'),
        ("A unit after the number", 1234.5, '#,##0.00 "kg"'),
        ("A half rounds up", 2.5, "0"),
        ("A half rounds away from zero", -2.5, "0"),
        ("A half in the third decimal", 1.005, "0.00"),
        ("True or false", True, "General"),
    ]
    for label, value, number_format in rows:
        sheet.append([label, value])
        sheet.cell(row=sheet.max_row, column=2).number_format = number_format
    sheet.column_dimensions["A"].width = 40
    sheet.column_dimensions["B"].width = 24
    workbook.save(folder / "excel-numbers-more.xlsx")
    note(
        "excel-numbers-more.xlsx",
        "excel",
        "scientific notation, leading zeros and the other formats a workbook uses for its numbers",
        exact_cells=True,
        accepted=[{"reference": "09:30", "ours": "9:30", "why": "Excel writes the hour of h:mm AM/PM without a zero in front; LibreOffice writes one"}],
    )


def excel_general(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "General"
    sheet_paper(sheet)
    sheet.append(["A number without a format", "In a narrow column", "In a wide column"])
    rows = [
        ("A whole number", 42),
        ("Money without a format", 1234.5),
        ("A third", 1 / 3),
        ("Two thirds", 2 / 3),
        ("Ten thirds", 10 / 3),
        ("A hundred thirds", 100 / 3),
        ("Minus a third", -1 / 3),
        ("A sum of tenths", 0.1 + 0.2),
        ("Pi", 3.141592653589793),
        ("Eight digits", 12345678),
        ("Twelve digits", 123456789012),
        ("Sixteen digits", 1234567890123456),
        ("A small number", 0.000001234),
        ("A very small number", 1.234e-12),
        ("A very large number", 1.5e20),
        ("Nine digits", 123456789),
        ("Eleven digits", 12345678901),
        ("Eleven digits and a half", 12345678901.5),
        ("Minus twelve digits", -123456789012),
        ("Seven digits and decimals", 1234567.891),
        ("Eight digits and a decimal", 12345678.9),
        ("Nine digits and a decimal", 123456789.1),
        ("Four zeros, then digits", 0.00012345),
        ("Five zeros, then digits", 0.000012345),
        ("Three zeros, then digits", 0.0012345),
        ("One in ten million", 0.0000001),
        ("One in ten thousand million", 0.0000000001),
        ("Almost a hundred million", 99999999.5),
        ("Almost one", 0.99999999999),
        ("A tenth", 0.1),
        ("Minus a small number", -0.000001234),
        ("A hundred thousand million", 100000000000),
    ]
    for label, value in rows:
        sheet.append([label, value, value])
    sheet.column_dimensions["A"].width = 30
    sheet.column_dimensions["C"].width = 26
    workbook.save(folder / "excel-general.xlsx")
    note("excel-general.xlsx", "excel", "numbers without a format, in a column of the usual width and in a wide one", exact_cells=True)


def excel_number_table(folder: Path) -> None:
    """Formats that put text between digits, leave places empty, drop decimals that are zero,
    write fractions, or count time past a day - each beside the number it is used on."""
    hours = datetime.timedelta
    phone = "[<=9999999]###-####;(###) ###-####"
    rows = [
        ("000-00-0000", 123456789),
        ("000-00-0000", 42),
        ("000-00-0000", 1234567890),
        ("000-000", -12345),
        ("00000-0000", 123456789),
        ("(000) 000-0000", 5551234567),
        ("00-000-00", 1234567),
        ("###-####", 5551234),
        ("###-####", 1234),
        (phone, 5551234),
        (phone, 5551234567),
        ("0000 0000 0000", 123456781234),
        ('00"h"00"m"', 1230),
        ("???", 5),
        ("?,???", 42),
        ("?,???", 1234),
        ("0.0?", 1.5),
        ("0.0?", 1.25),
        ("0.??", 2),
        ("???.???", 12.5),
        ("0.0??", 3.14159),
        ("0.##", 1.5),
        ("0.##", 2),
        ("0.##", 1.256),
        ("#,##0.##", 1234.5),
        ("0.0#", 1.5),
        ("0.0#", 1.25),
        ("#.##", 0.5),
        ("#.00", 0.5),
        (".00", 12.5),
        ("0.#0", 1.5),
        ("#,##0.0#%", 0.12345),
        ("0.0#%", 0.5),
        ("# ?/?", 0.375),
        ("# ?/?", 3.1416),
        ("# ??/??", 3.1416),
        ("# ???/???", 3.1416),
        ("# ?/2", 2.5),
        ("# ?/4", 2.3),
        ("# ?/8", 2.625),
        ("# ??/16", 1.4375),
        ("# ??/100", 2.345),
        ("# ?/10", 2.34),
        ("?/?", 2.625),
        ("??/??", 2.625),
        ("# ?/?", 3),
        ("# ?/?", 2.999),
        ("# ?/?", -0.5),
        ("0 ?/?", 0.5),
        ("# ?/?", 1 / 3),
        ("# ??/??", 0.1),
        ("# ??/??", -2.75),
        ("[h]:mm", hours(hours=36, minutes=15)),
        ("[h]:mm:ss", hours(hours=36, minutes=15, seconds=30)),
        ("[hh]:mm", hours(hours=5, minutes=7)),
        ("[mm]:ss", hours(minutes=135, seconds=30)),
        ("[m]:ss", hours(minutes=2, seconds=5)),
        ("[s]", hours(minutes=2, seconds=5)),
        ("[ss]", hours(seconds=5)),
        ("[h]", hours(hours=36, minutes=36)),
        ("[h]:mm", hours(hours=23, minutes=59, seconds=59)),
        ("[h]:mm:ss", hours(seconds=59, milliseconds=600)),
        ('[h]" hours"', hours(hours=49)),
        ("[m]", hours(minutes=90, seconds=30)),
        ('#,##0,"K"', 1234567),
        ('0.0,,"M"', 1234567890),
        ("#,##0,", 1500),
        ("0.00,", 1234),
        ('"$"#,##0.00', -5),
        ('0.00 "kg"', -5),
        ("+0.0;-0.0;0.0", 2.5),
        ("+0.0;-0.0;0.0", -2.5),
        ("+0.0;-0.0;0.0", 0),
        ('0" units"', 3),
        ("#,##0_);(#,##0)", -1234),
        ("0.00", -0.001),
        ("#,##0.00", 0.005),
        ("0.0", 0.05),
        ("00.00", 3.14159),
        ("0%", 1.065),
    ]
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Formats"
    sheet_paper(sheet)
    sheet.append(["Format", "Number as it is kept", "Written"])
    for number_format, value in rows:
        kept = value.total_seconds() / 86400 if isinstance(value, datetime.timedelta) else value
        sheet.append([number_format, repr(kept), value])
        sheet.cell(row=sheet.max_row, column=1).number_format = "@"
        sheet.cell(row=sheet.max_row, column=2).alignment = Alignment(horizontal="right")
        sheet.cell(row=sheet.max_row, column=3).number_format = number_format
    sheet.column_dimensions["A"].width = 36
    sheet.column_dimensions["B"].width = 24
    sheet.column_dimensions["C"].width = 24
    workbook.save(folder / "excel-number-table.xlsx")
    note(
        "excel-number-table.xlsx",
        "excel",
        "eighty numbers beside their formats: text between digits, places left empty, decimals left out, fractions, time past a day",
        exact_cells=True,
        accepted=[{"reference": "-1,234", "ours": "(1,234)", "why": REGIONAL}],
    )


def excel_narrow(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Narrow"
    sheet_paper(sheet)
    sheet.append(["What does not fit its column", "Narrow", "Wide enough"])
    rows = [
        ("A number with thousands and decimals", 1234567.891, "#,##0.00"),
        ("A currency amount", 98765.43, '"$"#,##0.00'),
        ("A date", datetime.date(2026, 3, 9), "d mmmm yyyy"),
        ("A percentage", 1234.5678, "0.00%"),
        ("A number that fits", 12.5, "0.0"),
        ("Scientific notation", 602214076000000000000000, "0.0000E+00"),
        ("A negative amount", -1234567.891, "#,##0.00"),
    ]
    for label, value, number_format in rows:
        sheet.append([label, value, value])
        for column in (2, 3):
            sheet.cell(row=sheet.max_row, column=column).number_format = number_format
    sheet.append(["Words that are too long are cut off, or run on", "A sentence too long for its cell", "beside it"])
    sheet.cell(row=sheet.max_row, column=3).alignment = Alignment(horizontal="right")
    sheet.column_dimensions["A"].width = 44
    sheet.column_dimensions["B"].width = 7
    sheet.column_dimensions["C"].width = 22
    workbook.save(folder / "excel-narrow.xlsx")
    note(
        "excel-narrow.xlsx",
        "excel",
        "numbers and dates in a column too narrow for them, which Excel prints as number signs",
        exact_cells=True,
        accepted=[
            {"reference": "12,34,567.89", "ours": "1,234,567.89", "why": REGIONAL},
            {"reference": "-12,34,567.89", "ours": "-1,234,567.89", "why": REGIONAL},
        ],
    )


def excel_formulas(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Formulas"
    sheet_paper(sheet)
    sheet.append(["Item", "Quantity", "Price", "Total"])
    for index, (item, quantity, price) in enumerate([("Paper", 12, 4.25), ("Ink", 3, 19.9), ("Staples", 40, 0.35), ("Folders", 7, 2.1)], start=2):
        sheet.append([item, quantity, price, f"=B{index}*C{index}"])
        sheet.cell(row=index, column=3).number_format = "0.00"
        sheet.cell(row=index, column=4).number_format = "#,##0.00"
    figures = [
        ("Sum", "=SUM(D2:D5)", "#,##0.00"),
        ("Average", "=AVERAGE(D2:D5)", "0.000"),
        ("Largest", "=MAX(D2:D5)", "0.00"),
        ("Count", "=COUNT(B2:B5)", "0"),
        ("A share", "=D2/SUM(D2:D5)", "0.0%"),
        ("Rounded", "=ROUND(D3/7,3)", "0.000"),
        ("A choice", '=IF(D2>D3,"Paper costs more","Ink costs more")', "General"),
        ("Joined", '=A2&" and "&A3', "General"),
        ("A lookup", '=VLOOKUP("Staples",A2:D5,4,FALSE)', "0.00"),
        ("From the other sheet", "=Rates!B1*100", "0.0"),
        ("A date and thirty days", "=DATE(2026,3,9)+30", "yyyy-mm-dd"),
        ("Nothing to divide by", "=B2/0", "General"),
        ("A third, without a format", "=1/3", "General"),
        ("A sum of tenths, without a format", "=0.1+0.2", "General"),
    ]
    for label, formula, number_format in figures:
        sheet.append([label, None, None, formula])
        sheet.cell(row=sheet.max_row, column=4).number_format = number_format
    sheet.column_dimensions["A"].width = 34
    sheet.column_dimensions["D"].width = 26
    rates = workbook.create_sheet("Rates")
    sheet_paper(rates)
    rates["A1"], rates["B1"] = "Rate", 0.175
    with tempfile.TemporaryDirectory() as work:
        source = Path(work) / "excel-formulas.xlsx"
        workbook.save(source)
        written = by_libreoffice(source, "xlsx:Calc MS Excel 2007 XML", folder)
    if written is None:
        print("excel-formulas.xlsx: left out - LibreOffice works its formulas out, and it was not found or did not write it")
        return
    note(
        "excel-formulas.xlsx",
        "excel",
        "formulas: what is printed is the value the program that saved the workbook left in it",
        exact_cells=True,
        writtenBy="openpyxl, then saved again by LibreOffice so that every formula holds its value",
    )


def excel_print_area(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Print area"
    sheet_paper(sheet)
    for column in range(1, 7):
        sheet.cell(row=1, column=column, value=f"Field {column}").font = Font(bold=True)
    for row in range(2, 61):
        for column in range(1, 7):
            sheet.cell(row=row, column=column, value=f"r{row}c{column}")
    sheet["H2"] = "Outside the print area"
    sheet["A70"] = "Outside the print area, below"
    sheet.print_area = "A1:F45"
    sheet.row_breaks.append(Break(id=20))
    workbook.save(folder / "excel-print-area.xlsx")
    note("excel-print-area.xlsx", "excel", "a print area of 45 rows and six columns, with a page break set after row 20", pages=2, absent="Outside the print area")


def excel_fit(folder: Path) -> None:
    workbook = Workbook()
    one = workbook.active
    one.title = "One page"
    sheet_paper(one)
    for row in range(1, 61):
        for column in range(1, 13):
            one.cell(row=row, column=column, value=f"a{row}.{column}")
    one.sheet_properties.pageSetUpPr.fitToPage = True
    one.page_setup.fitToWidth = 1
    one.page_setup.fitToHeight = 1
    smaller = workbook.create_sheet("Seventy percent")
    sheet_paper(smaller)
    for row in range(1, 41):
        for column in range(1, 14):
            smaller.cell(row=row, column=column, value=f"b{row}.{column}")
    smaller.page_setup.scale = 70
    workbook.save(folder / "excel-fit.xlsx")
    note("excel-fit.xlsx", "excel", "a sheet fitted on one page, and a sheet printed at 70 percent so that its 13 columns fit the width", pages=2)


# --------------------------------------------------------------------------- PowerPoint


def deck(wide: bool = False) -> Presentation:
    presentation = Presentation()
    if wide:
        presentation.slide_width, presentation.slide_height = Inches(13.333), Inches(7.5)
    return presentation


def ppt_titles(folder: Path) -> None:
    presentation = deck()
    slide = presentation.slides.add_slide(presentation.slide_layouts[0])
    slide.shapes.title.text = "Quarterly review"
    slide.placeholders[1].text = "Prepared for the committee"
    slide = presentation.slides.add_slide(presentation.slide_layouts[1])
    slide.shapes.title.text = "What changed"
    frame = slide.placeholders[1].text_frame
    frame.text = "Revenue grew by twelve percent"
    for level, line in [(1, "Mostly in the northern depots"), (1, "Costs stayed flat"), (2, "Shipping took three working days"), (0, "A follow-up report is due in March")]:
        paragraph = frame.add_paragraph()
        paragraph.text = line
        paragraph.level = level
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = "A title and nothing else"
    presentation.save(folder / "ppt-titles.pptx")
    note("ppt-titles.pptx", "powerpoint", "a title slide, bullets on three levels, a slide with only a title", pages=3)


def ppt_shapes(folder: Path) -> None:
    presentation = deck()
    slide = presentation.slides.add_slide(presentation.slide_layouts[6])
    for index, (kind, colour) in enumerate([(MSO_SHAPE.RECTANGLE, (0x1F, 0x4E, 0x79)), (MSO_SHAPE.OVAL, (0xC0, 0x00, 0x00)), (MSO_SHAPE.ROUNDED_RECTANGLE, (0x70, 0xAD, 0x47)), (MSO_SHAPE.ISOSCELES_TRIANGLE, (0xFF, 0xC0, 0x00))]):
        shape = slide.shapes.add_shape(kind, Inches(0.6 + index * 2.3), Inches(0.8), Inches(1.9), Inches(1.5))
        shape.fill.solid()
        shape.fill.fore_color.rgb = SlideColor(*colour)
        shape.line.color.rgb = SlideColor(0, 0, 0)
        shape.line.width = SlidePt(2)
        shape.text_frame.text = f"Shape {index + 1}"
    line = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(0.6), Inches(3.2), Inches(9.2), Inches(3.2))
    line.line.width = SlidePt(4)
    line.line.color.rgb = SlideColor(0x70, 0x30, 0xA0)
    group = slide.shapes.add_group_shape()
    for index in range(3):
        part = group.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(1 + index * 1.2), Inches(4.2 + index * 0.4), Inches(1.5), Inches(1.2))
        part.fill.solid()
        part.fill.fore_color.rgb = SlideColor(0xBD, 0xD7 - index * 40, 0xEE)
    box = slide.shapes.add_textbox(Inches(5.5), Inches(4.2), Inches(3.8), Inches(1.6))
    box.text_frame.word_wrap = True
    box.text_frame.text = "A text box beside a group of three rectangles. " + SENTENCES[1]
    presentation.save(folder / "ppt-shapes.pptx")
    note("ppt-shapes.pptx", "powerpoint", "shapes with fills and outlines, a line, a group, a text box", fills=["1F4E79", "C00000", "70AD47", "FFC000"])


def ppt_pictures(folder: Path) -> None:
    presentation = deck()
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = "Pictures"
    slide.shapes.add_picture(picture("bars"), Inches(0.6), Inches(1.7), width=Inches(4.2))
    cropped = slide.shapes.add_picture(picture("photo"), Inches(5.2), Inches(1.7), width=Inches(4.2))
    cropped.crop_left, cropped.crop_right = 0.2, 0.2
    slide.shapes.add_picture(picture("bars", 300, 300), Inches(4.0), Inches(5.0), width=Inches(1.8))
    presentation.save(folder / "ppt-pictures.pptx")
    note("ppt-pictures.pptx", "powerpoint", "three pictures on a slide, one of them cropped at both sides", pictures=3)


def ppt_table(folder: Path) -> None:
    presentation = deck()
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = "A table"
    table = slide.shapes.add_table(5, 3, Inches(0.8), Inches(1.8), Inches(8.4), Inches(3.2)).table
    for column, label in enumerate(["Region", "Sales", "Share"]):
        table.cell(0, column).text = label
    for row, (region, sales, share) in enumerate([("North", "120", "27 %"), ("South", "98", "22 %"), ("East", "151", "34 %"), ("West", "77", "17 %")], start=1):
        for column, value in enumerate([region, sales, share]):
            table.cell(row, column).text = value
    presentation.save(folder / "ppt-table.pptx")
    note("ppt-table.pptx", "powerpoint", "a table of five rows with the style a new table gets")


def ppt_backgrounds(folder: Path) -> None:
    presentation = deck()
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = "A background of one colour"
    slide.background.fill.solid()
    slide.background.fill.fore_color.rgb = SlideColor(0xFF, 0xE6, 0x99)
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = "A background that runs from blue to white"
    slide.background.fill.gradient()
    slide.background.fill.gradient_angle = 90
    stops = slide.background.fill.gradient_stops
    stops[0].color.rgb = SlideColor(0x1F, 0x4E, 0x79)
    stops[1].color.rgb = SlideColor(0xFF, 0xFF, 0xFF)
    slide = presentation.slides.add_slide(presentation.slide_layouts[6])
    slide.shapes.add_picture(picture("photo", 1024, 768), 0, 0, width=presentation.slide_width, height=presentation.slide_height)
    label = slide.shapes.add_textbox(Inches(1), Inches(3), Inches(8), Inches(1))
    label.text_frame.text = "A picture that fills the slide, with words on it"
    presentation.save(folder / "ppt-backgrounds.pptx")
    note("ppt-backgrounds.pptx", "powerpoint", "backgrounds: one colour, a gradient, a picture over the whole slide", pages=3)


def ppt_chart(folder: Path) -> None:
    presentation = deck()
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = "Sales by region"
    data = CategoryChartData()
    data.categories = ["North", "South", "East", "West"]
    data.add_series("This year", (120, 98, 151, 77))
    data.add_series("Last year", (101, 110, 133, 80))
    slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(1), Inches(1.6), Inches(8), Inches(5), data)
    presentation.save(folder / "ppt-chart.pptx")
    note("ppt-chart.pptx", "powerpoint", "a column chart with two series", chart=True)


def ppt_wide_and_hidden(folder: Path) -> None:
    presentation = deck(wide=True)
    for index in range(3):
        slide = presentation.slides.add_slide(presentation.slide_layouts[1])
        slide.shapes.title.text = f"Wide slide {index + 1}"
        slide.placeholders[1].text_frame.text = SENTENCES[index]
        if index == 1:
            slide.shapes.title.text = "A hidden slide"
            slide._element.set("show", "0")
    presentation.save(folder / "ppt-wide-hidden.pptx")
    note("ppt-wide-hidden.pptx", "powerpoint", "slides of 16 by 9, the second of three hidden", pages=2, absent="A hidden slide")


def slide_part(markup: str):
    """An element of a slide from its markup; the prefixes p, a and r are declared for it."""
    return slide_xml(markup.replace("<p:sp>", f"<p:sp {slide_namespaces('p', 'a', 'r')}>", 1).replace("<p:pic>", f"<p:pic {slide_namespaces('p', 'a', 'r')}>", 1))


def ppt_master(folder: Path) -> None:
    presentation = deck()
    master = presentation.slide_master
    _, relation = master.part.get_or_add_image_part(picture("bars", 300, 300))
    width, height = presentation.slide_width, presentation.slide_height
    master.shapes._spTree.append(
        slide_part(
            '<p:pic><p:nvPicPr><p:cNvPr id="900" name="Logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'
            f'<p:blipFill><a:blip r:embed="{relation}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>'
            f'<p:spPr><a:xfrm><a:off x="{width - Inches(1.3)}" y="{Inches(0.2)}"/><a:ext cx="{Inches(1.0)}" cy="{Inches(1.0)}"/></a:xfrm>'
            '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
        )
    )
    master.shapes._spTree.append(
        slide_part(
            '<p:sp><p:nvSpPr><p:cNvPr id="901" name="Band"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
            f'<p:spPr><a:xfrm><a:off x="0" y="{height - Inches(0.18)}"/><a:ext cx="{width}" cy="{Inches(0.18)}"/></a:xfrm>'
            '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="1F4E79"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr>'
            '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>'
        )
    )
    for index in range(3):
        layout = presentation.slide_layouts[1]
        slide = presentation.slides.add_slide(layout)
        slide.shapes.title.text = f"Slide {index + 1} of a deck with a master"
        slide.placeholders[1].text_frame.text = SENTENCES[index + 1]
        places = {str(place.placeholder_format.type).split(".")[-1].split(" ")[0]: place.placeholder_format.idx for place in layout.placeholders}
        slide.shapes._spTree.append(
            slide_part(
                '<p:sp><p:nvSpPr><p:cNvPr id="910" name="Footer"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
                f'<p:nvPr><p:ph type="ftr" sz="quarter" idx="{places.get("FOOTER", 11)}"/></p:nvPr></p:nvSpPr><p:spPr/>'
                '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Paperloom sample deck</a:t></a:r></a:p></p:txBody></p:sp>'
            )
        )
        slide.shapes._spTree.append(
            slide_part(
                '<p:sp><p:nvSpPr><p:cNvPr id="911" name="Slide number"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
                f'<p:nvPr><p:ph type="sldNum" sz="quarter" idx="{places.get("SLIDE_NUMBER", 12)}"/></p:nvPr></p:nvSpPr><p:spPr/>'
                '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US"/><a:t>&#8249;#&#8250;</a:t></a:fld></a:p></p:txBody></p:sp>'
            )
        )
    presentation.save(folder / "ppt-master.pptx")
    note(
        "ppt-master.pptx",
        "powerpoint",
        "what a master gives every slide: a logo, a band of colour, a footer and the number of the slide",
        pages=3,
        pictures=3,
        footer="Paperloom sample deck",
        fills=["1F4E79"],
    )


def ppt_autofit_and_arrows(folder: Path) -> None:
    presentation = deck()
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = "Text made smaller to fit its box"
    box = slide.shapes.add_textbox(Inches(0.8), Inches(1.8), Inches(8.4), Inches(2.6))
    frame = box.text_frame
    frame.word_wrap = True
    frame.text = text(4)
    for index in range(1, 4):
        frame.add_paragraph().text = text(3, index)
    for paragraph in frame.paragraphs:
        for run in paragraph.runs:
            run.font.size = SlidePt(24)
    body = frame._txBody.find(qn_slide("a:bodyPr"))
    for child in list(body):
        body.remove(child)
    fitted = body.makeelement(qn_slide("a:normAutofit"), {"fontScale": "62500", "lnSpcReduction": "20000"})
    body.append(fitted)

    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = "Lines with arrowheads"
    for index, (head, tail) in enumerate([(None, "triangle"), ("triangle", "triangle"), (None, "arrow"), ("oval", "stealth")]):
        line = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(1.0), Inches(2.2 + index * 1.1), Inches(8.6), Inches(2.2 + index * 1.1))
        line.line.width = SlidePt(3)
        line.line.color.rgb = SlideColor(0x1F, 0x4E, 0x79)
        outline = line._element.spPr.get_or_add_ln()
        for name, kind in (("a:headEnd", head), ("a:tailEnd", tail)):
            if kind:
                end = outline.makeelement(qn_slide(name), {"type": kind, "w": "lg", "len": "lg"})
                outline.append(end)
    presentation.save(folder / "ppt-autofit-arrows.pptx")
    note("ppt-autofit-arrows.pptx", "powerpoint", "text PowerPoint made smaller to fit its box, and four lines with arrowheads", pages=2)


def ppt_show(folder: Path) -> None:
    presentation = deck()
    for index in range(2):
        slide = presentation.slides.add_slide(presentation.slide_layouts[1])
        slide.shapes.title.text = f"A show that opens as a show, slide {index + 1}"
        slide.placeholders[1].text_frame.text = SENTENCES[index + 2]
    packed = io.BytesIO()
    presentation.save(packed)
    packed.seek(0)
    deck_kind = "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"
    show_kind = "application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml"
    with zipfile.ZipFile(packed) as source, zipfile.ZipFile(folder / "ppt-show.ppsx", "w", zipfile.ZIP_DEFLATED) as target:
        for item in source.infolist():
            data = source.read(item.filename)
            if item.filename == "[Content_Types].xml":
                data = data.decode("utf-8").replace(deck_kind, show_kind).encode("utf-8")
            target.writestr(item, data)
    note("ppt-show.ppsx", "powerpoint", "a presentation saved as a show (.ppsx)", pages=2)


WRITERS = [
    word_text,
    word_lists,
    word_tables,
    word_long_table,
    word_pictures,
    word_header_footer,
    word_sections,
    word_fonts,
    word_nested_table,
    word_columns,
    word_first_page,
    word_chart,
    word_page_tops,
    word_footnotes,
    word_boxes,
    word_text_boxes,
    word_wrapped_picture,
    word_contents,
    excel_numbers,
    excel_numbers_more,
    excel_number_table,
    excel_general,
    excel_narrow,
    excel_formulas,
    excel_formatting,
    excel_sheets,
    excel_wide,
    excel_print,
    excel_print_area,
    excel_fit,
    excel_chart,
    excel_chart_without_numbers,
    excel_conditional,
    ppt_titles,
    ppt_shapes,
    ppt_pictures,
    ppt_table,
    ppt_backgrounds,
    ppt_chart,
    ppt_wide_and_hidden,
    ppt_master,
    ppt_autofit_and_arrows,
    ppt_show,
]


def main() -> None:
    global SOFFICE
    arguments = sys.argv[1:]
    chosen = None
    if "--soffice" in arguments:
        at = arguments.index("--soffice")
        chosen = Path(arguments[at + 1]) if at + 1 < len(arguments) else None
        del arguments[at : at + 2]
    if len(arguments) != 1:
        raise SystemExit(__doc__)
    named = os.environ.get("SOFFICE_PATH") or shutil.which("soffice") or shutil.which("libreoffice")
    for candidate in (chosen, Path(named) if named else None):
        if candidate is not None and candidate.exists():
            SOFFICE = candidate
            break
    if SOFFICE is None:
        print("LibreOffice was not found: the documents it writes are left out")
    folder = Path(arguments[0])
    folder.mkdir(parents=True, exist_ok=True)
    for writer in WRITERS:
        writer(folder)
    (folder / "manifest.json").write_text(json.dumps(MANIFEST, indent=2) + "\n", encoding="utf-8", newline="\n")
    for entry in MANIFEST:
        print(f"{entry['file']}: {(folder / entry['file']).stat().st_size} bytes - {entry['feature']}")
    _ = Emu  # the unit of a slide, kept for whoever adds a document


if __name__ == "__main__":
    main()
