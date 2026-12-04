"""The documents the Office conversions are judged on (docs/17-phase-4-plan.md, section 5.1).

    engine/.venv/Scripts/python scripts/make-office-samples.py <folder>

Each document is there for one class of features and says so in `manifest.json`, which is written
beside the documents. They are written by python-docx, openpyxl and python-pptx - development
tools, not part of the product - and hold no real content. Every page is A4 unless the document
is there for another size, so that a difference in paper is a finding and not an accident of
the libraries' defaults.
"""

from __future__ import annotations

import datetime
import io
import json
import sys
from pathlib import Path

from docx import Document
from docx.enum.section import WD_ORIENT, WD_SECTION
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Cm, Mm, Pt, RGBColor
from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.formatting.rule import CellIsRule, ColorScaleRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor as SlideColor
from pptx.enum.chart import XL_CHART_TYPE
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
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
    document.add_heading("A third level", level=3)
    document.add_paragraph(text(6, 1))
    document.save(folder / "word-text.docx")
    note("word-text.docx", "word", "character formatting, alignment, indents and spacing, three levels of headings", bold=True, italic=True)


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


# --------------------------------------------------------------------------- Excel


def sheet_a4(sheet, landscape: bool = False) -> None:
    sheet.page_setup.paperSize = sheet.PAPERSIZE_A4
    sheet.page_setup.orientation = "landscape" if landscape else "portrait"


def excel_numbers(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Numbers"
    sheet_a4(sheet)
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
    note("excel-numbers.xlsx", "excel", "number, date and time formats", exact_cells=True)


def excel_formatting(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Formatting"
    sheet_a4(sheet)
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
        sheet.cell(row=row, column=3, value=SENTENCES[row % len(SENTENCES)]).alignment = Alignment(horizontal="right")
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
        sheet_a4(sheet)
        sheet["A1"] = f"This is the sheet called {sheet.title}"
        for row in range(2, 8):
            sheet.cell(row=row, column=1, value=f"{sheet.title} line {row - 1}")
            sheet.cell(row=row, column=2, value=row * 11)
        sheet.column_dimensions["A"].width = 34
    workbook["Hidden notes"].sheet_state = "hidden"
    workbook.save(folder / "excel-sheets.xlsx")
    note("excel-sheets.xlsx", "excel", "three sheets that are printed and one that is hidden", pages=3, absent="Hidden notes line")


def excel_wide(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Wide"
    sheet_a4(sheet)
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
    sheet_a4(sheet, landscape=True)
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


def excel_chart(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Chart"
    sheet_a4(sheet)
    sheet.append(["Region", "Sales"])
    for region, sales in [("North", 120), ("South", 98), ("East", 151), ("West", 77)]:
        sheet.append([region, sales])
    chart = BarChart()
    chart.title = "Sales by region"
    chart.add_data(Reference(sheet, min_col=2, min_row=1, max_row=5), titles_from_data=True)
    chart.set_categories(Reference(sheet, min_col=1, min_row=2, max_row=5))
    chart.width, chart.height = 14, 8
    sheet.add_chart(chart, "D2")
    workbook.save(folder / "excel-chart.xlsx")
    note("excel-chart.xlsx", "excel", "a bar chart beside its numbers", chart=True)


def excel_conditional(folder: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Rules"
    sheet_a4(sheet)
    sheet.append(["Month", "Score", "Trend"])
    for index, score in enumerate([12, 48, 73, 91, 35, 66, 80, 5, 57, 99]):
        sheet.append([f"Month {index + 1}", score, score])
    sheet.conditional_formatting.add("B2:B11", CellIsRule(operator="greaterThan", formula=["60"], fill=PatternFill("solid", bgColor="C6EFCE", fgColor="C6EFCE")))
    sheet.conditional_formatting.add("C2:C11", ColorScaleRule(start_type="min", start_color="F8696B", end_type="max", end_color="63BE7B"))
    workbook.save(folder / "excel-conditional.xlsx")
    note("excel-conditional.xlsx", "excel", "conditional formatting: a rule that fills cells above a value, and a scale of colours")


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


WRITERS = [
    word_text,
    word_lists,
    word_tables,
    word_long_table,
    word_pictures,
    word_header_footer,
    word_sections,
    word_fonts,
    excel_numbers,
    excel_formatting,
    excel_sheets,
    excel_wide,
    excel_print,
    excel_chart,
    excel_conditional,
    ppt_titles,
    ppt_shapes,
    ppt_pictures,
    ppt_table,
    ppt_backgrounds,
    ppt_chart,
    ppt_wide_and_hidden,
]


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    for writer in WRITERS:
        writer(folder)
    (folder / "manifest.json").write_text(json.dumps(MANIFEST, indent=2) + "\n", encoding="utf-8", newline="\n")
    for entry in MANIFEST:
        print(f"{entry['file']}: {(folder / entry['file']).stat().st_size} bytes - {entry['feature']}")
    _ = Emu  # the unit of a slide, kept for whoever adds a document


if __name__ == "__main__":
    main()
