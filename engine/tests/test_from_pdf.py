"""Convert from PDF: images, Word, Excel, PowerPoint, PDF/A, HTML, text."""

from __future__ import annotations

import io

import pikepdf
import pymupdf
import pytest
from PIL import Image, ImageStat

from conftest import HOST_ENV, open_checked

needs_ghostscript = pytest.mark.skipif(not HOST_ENV["ghostscript"], reason="Ghostscript is not installed")
needs_ocr = pytest.mark.skipif(not HOST_ENV["tessdata"], reason="Tesseract language data is not installed")


# --------------------------------------------------------------------------- images


def test_pdf_to_jpg_renders_each_page(run, text_pdf):
    result = run.run("pdf-to-jpg", [text_pdf], {"quality": "normal"})
    assert [path.name for path in result.paths] == ["report-page-01.jpg", "report-page-02.jpg", "report-page-03.jpg"]
    for path in result.paths:
        with Image.open(path) as image:
            assert image.format == "JPEG" and abs(image.width - 1240) <= 1 and abs(image.height - 1754) <= 1  # A4 at 150 dpi
            assert ImageStat.Stat(image.convert("L")).extrema[0][0] < 80  # the text was actually drawn


def test_pdf_to_image_options(run, mixed_pdf):
    high = run.run("pdf-to-jpg", [mixed_pdf], {"quality": "high", "pages": "2-3", "grayscale": True})
    assert len(high.paths) == 2
    with Image.open(high.paths[0]) as image:
        assert image.size == (2550, 3300) and image.mode == "L"  # US Letter at 300 dpi
    transparent = run.run("pdf-to-png", [mixed_pdf], {"quality": "screen", "pages": "1", "transparent": True})
    with Image.open(transparent.path) as image:
        assert image.format == "PNG" and image.mode == "RGBA"
        assert image.getpixel((5, 5))[3] == 0  # empty paper is transparent


def test_extract_embedded_images(run, photo_pdf, text_pdf):
    result = run.run("pdf-to-png", [photo_pdf], {"mode": "extract"})
    assert len(result.paths) == 4
    with Image.open(result.paths[0]) as image:
        assert image.size == (2400, 1800) and image.format == "PNG"
    error = run.fails("pdf-to-jpg", [text_pdf], {"mode": "extract"})
    assert error.code == "NOTHING_TO_DO"


# --------------------------------------------------------------------------- Word


def _docx_text(path) -> str:
    from docx import Document

    document = Document(str(path))
    parts = [paragraph.text for paragraph in document.paragraphs]
    for table in document.tables:
        for row in table.rows:
            parts.extend(cell.text for cell in row.cells)
    return " ".join(" ".join(parts).split())


@pytest.mark.parametrize("layout", ["exact", "flow"])
def test_pdf_to_word_keeps_the_text_editable(run, text_pdf, layout):
    result = run.run("pdf-to-word", [text_pdf], {"layout": layout})
    assert result.entries[0]["method"] == layout
    text = _docx_text(result.path)
    for expected in ("Alpha page 1", "Alpha page 3", "Quarterly revenue grew by twelve percent", "follow-up report in March"):
        assert expected in text


def test_pdf_to_word_flow_builds_headings_and_tables(run, table_pdf):
    from docx import Document

    result = run.run("pdf-to-word", [table_pdf], {"layout": "flow"})
    document = Document(str(result.path))
    assert any(paragraph.style.name.startswith("Heading") and "Invoice 2026-0042" in paragraph.text for paragraph in document.paragraphs)
    assert len(document.tables) == 1
    cells = [[cell.text for cell in row.cells] for row in document.tables[0].rows]
    assert cells[0] == ["Item", "Quantity", "Unit price", "Total"] and cells[2] == ["Toner", "3", "1,250.00", "3,750.00"]


def test_pdf_to_word_reads_rotated_and_protected_files(run, rotated_pdf, encrypted_pdf):
    rotated = _docx_text(run.run("pdf-to-word", [rotated_pdf], {"layout": "exact"}).path)
    assert "Rotation 90" in rotated and "Rotation 270" in rotated
    assert run.fails("pdf-to-word", [encrypted_pdf]).code == "PASSWORD_REQUIRED"
    assert "Alpha page 2" in _docx_text(run.run("pdf-to-word", [encrypted_pdf], passwords={0: "s3cret!"}).path)


def test_scanned_pdf_to_word_is_honest_without_ocr(run, scanned_pdf):
    from docx import Document

    result = run.run("pdf-to-word", [scanned_pdf], {"layout": "flow"})
    document = Document(str(result.path))
    assert len(document.inline_shapes) == 3 and not _docx_text(result.path)
    assert any("no selectable text" in note for note in result.notes)


@needs_ocr
def test_scanned_pdf_to_word_with_ocr(run, scanned_pdf):
    result = run.run("pdf-to-word", [scanned_pdf], {"ocr": True})
    text = _docx_text(result.path)
    assert "Alpha page 1" in text and "Quarterly revenue" in text


def test_ocr_request_without_language_data_is_refused(run, scanned_pdf):
    error = run.fails("pdf-to-word", [scanned_pdf], {"ocr": True}, env={"tessdata": None})
    assert error.code == "TOOL_UNAVAILABLE" and error.detail["requires"] == "tessdata"


# --------------------------------------------------------------------------- Excel


def test_pdf_to_excel_extracts_tables_as_real_numbers(run, table_pdf):
    import openpyxl

    result = run.run("pdf-to-excel", [table_pdf])
    workbook = openpyxl.load_workbook(str(result.path))
    sheet = workbook["Page 1"]
    rows = [[cell.value for cell in row] for row in sheet.iter_rows()]
    header = next(index for index, row in enumerate(rows) if row[:4] == ["Item", "Quantity", "Unit price", "Total"])
    assert rows[header + 1][:4] == ["Paper A4", 12, 4.5, 54]
    assert rows[header + 2][:4] == ["Toner", 3, 1250, 3750]
    assert sheet.cell(row=header + 1, column=1).font.bold
    assert sheet.cell(row=header + 3, column=3).number_format == "#,##0.00"
    assert any("Invoice 2026-0042" in str(row[0]) for row in rows[:header])
    assert result.stats["tables"] == 1


def test_pdf_to_excel_sheet_layouts(run, mixed_pdf):
    import openpyxl

    many = openpyxl.load_workbook(str(run.run("pdf-to-excel", [mixed_pdf], {"layout": "multiple"}).path))
    assert many.sheetnames == [f"Page {number}" for number in range(1, 13)]
    one = openpyxl.load_workbook(str(run.run("pdf-to-excel", [mixed_pdf], {"layout": "single"}).path))
    assert one.sheetnames == ["Sheet1"]
    values = [cell.value for row in one["Sheet1"].iter_rows() for cell in row if cell.value]
    assert "Mixed page 1" in values and "Mixed page 12" in values


def test_pdf_to_excel_on_scans(run, scanned_pdf):
    assert run.fails("pdf-to-excel", [scanned_pdf]).code == "NO_TEXT"


@needs_ocr
def test_pdf_to_excel_on_scans_with_ocr(run, scanned_pdf):
    import openpyxl

    result = run.run("pdf-to-excel", [scanned_pdf], {"ocr": True})
    workbook = openpyxl.load_workbook(str(result.path))
    values = " ".join(str(cell.value) for sheet in workbook for row in sheet.iter_rows() for cell in row if cell.value)
    assert "Alpha page 2" in values


# --------------------------------------------------------------------------- PowerPoint


def test_pdf_to_powerpoint_editable_slides(run, text_pdf):
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    result = run.run("pdf-to-powerpoint", [text_pdf])
    presentation = Presentation(str(result.path))
    assert len(presentation.slides) == 3
    assert abs(presentation.slide_width / presentation.slide_height - 595.28 / 841.89) < 0.002
    for number, slide in enumerate(presentation.slides, start=1):
        pictures = [shape for shape in slide.shapes if shape.shape_type == MSO_SHAPE_TYPE.PICTURE]
        text = " ".join(shape.text_frame.text for shape in slide.shapes if shape.has_text_frame)
        assert len(pictures) == 1
        assert f"Alpha page {number}" in text and "Quarterly revenue" in text
        # The text lives in text boxes, so the background picture must not contain it a second time.
        with Image.open(io.BytesIO(pictures[0].image.blob)) as background:
            assert ImageStat.Stat(background.convert("L")).extrema[0][0] > 200
    heading = next(shape for shape in presentation.slides[0].shapes if shape.has_text_frame and "Alpha page 1" in shape.text_frame.text)
    run_font = heading.text_frame.paragraphs[0].runs[0].font
    assert abs(run_font.size.pt - 20) < 0.6 and run_font.bold


def test_pdf_to_powerpoint_image_mode_and_mixed_sizes(run, mixed_pdf, scanned_pdf):
    from pptx import Presentation

    result = run.run("pdf-to-powerpoint", [mixed_pdf], {"mode": "image"})
    presentation = Presentation(str(result.path))
    assert len(presentation.slides) == 12
    assert all(not any(shape.has_text_frame for shape in slide.shapes) for slide in presentation.slides)
    scanned = run.run("pdf-to-powerpoint", [scanned_pdf])
    assert any("no selectable text" in note for note in scanned.notes)


# --------------------------------------------------------------------------- PDF/A


@needs_ghostscript
@pytest.mark.parametrize("level", ["1b", "2b", "3b"])
def test_pdf_to_pdfa_declares_conformance_embeds_fonts_and_output_intent(run, text_pdf, level):
    result = run.run("pdf-to-pdfa", [text_pdf], {"conformance": level})
    assert result.entries[0]["conformance"] == f"PDF/A-{level}"
    with pikepdf.open(result.path) as pdf:
        with pdf.open_metadata(set_pikepdf_as_editor=False) as metadata:
            assert metadata["pdfaid:part"] == level[0] and metadata["pdfaid:conformance"] == "B"
        intents = pdf.Root.OutputIntents
        assert len(intents) == 1 and str(intents[0].S) == "/GTS_PDFA1" and int(intents[0].DestOutputProfile.N) == 3
        assert "/Encrypt" not in pdf.trailer
        for page in pdf.pages:
            for font in (page.Resources.get("/Font") or {}).values():
                descriptor = font.get("/FontDescriptor") or font.DescendantFonts[0].FontDescriptor
                assert any(key in descriptor for key in ("/FontFile", "/FontFile2", "/FontFile3")), "every font must be embedded"
    document = open_checked(result.path)
    assert document.page_count == 3 and "Alpha page 2" in document[1].get_text()
    document.close()


@needs_ghostscript
def test_pdf_to_pdfa_from_protected_and_scanned_files(run, encrypted_pdf, scanned_pdf):
    assert run.fails("pdf-to-pdfa", [encrypted_pdf]).code == "PASSWORD_REQUIRED"
    unlocked = run.run("pdf-to-pdfa", [encrypted_pdf], passwords={0: "s3cret!"})
    assert "Alpha page 1" in open_checked(unlocked.path)[0].get_text()
    scanned = run.run("pdf-to-pdfa", [scanned_pdf])
    assert open_checked(scanned.path).page_count == 3


def test_pdf_to_pdfa_never_fakes_conformance_without_ghostscript(run, text_pdf):
    error = run.fails("pdf-to-pdfa", [text_pdf], env={"ghostscript": None})
    assert error.code == "TOOL_UNAVAILABLE" and error.detail["requires"] == "ghostscript"


# --------------------------------------------------------------------------- HTML and text


def test_pdf_to_html_layout_and_flow(run, text_pdf, photo_pdf):
    layout = run.run("pdf-to-html", [text_pdf], {"mode": "layout"}).path.read_text(encoding="utf-8")
    assert layout.startswith("<!DOCTYPE html>") and layout.count('class="page"') == 3
    assert "Alpha page 2" in layout and "<title>Annual Report</title>" in layout and "position: absolute" in layout
    flow = run.run("pdf-to-html", [text_pdf], {"mode": "flow"}).path.read_text(encoding="utf-8")
    assert flow.count("<section") == 3 and "Quarterly revenue" in flow and "<p>" in flow
    with_images = run.run("pdf-to-html", [photo_pdf], {"mode": "flow"}).path.read_text(encoding="utf-8")
    without_images = run.run("pdf-to-html", [photo_pdf], {"mode": "flow", "images": False}).path.read_text(encoding="utf-8")
    assert "data:image" in with_images and "data:image" not in without_images and "Photo page 1" in without_images


def test_pdf_to_txt_options(run, text_pdf, rotated_pdf):
    marked = run.run("pdf-to-txt", [text_pdf]).path.read_text(encoding="utf-8")
    assert "--- Page 1 ---" in marked and "--- Page 3 ---" in marked and marked.index("Alpha page 1") < marked.index("Alpha page 2")
    selected = run.run("pdf-to-txt", [text_pdf], {"pages": "2", "pageBreaks": "none"}).path.read_text(encoding="utf-8")
    assert "Alpha page 2" in selected and "Alpha page 1" not in selected and "---" not in selected
    feeds = run.run("pdf-to-txt", [text_pdf], {"pageBreaks": "formfeed"}).path.read_text(encoding="utf-8")
    assert feeds.count("\f") == 3
    rotated = run.run("pdf-to-txt", [rotated_pdf]).path.read_text(encoding="utf-8")
    assert all(f"Rotation {angle}" in rotated for angle in (0, 90, 180, 270))


def test_pdf_to_txt_on_scans(run, scanned_pdf):
    error = run.fails("pdf-to-txt", [scanned_pdf])
    assert error.code == "NO_TEXT" and "scanned" in error.message


@needs_ocr
def test_pdf_to_txt_on_scans_with_ocr(run, scanned_pdf):
    result = run.run("pdf-to-txt", [scanned_pdf], {"ocr": True})
    text = result.path.read_text(encoding="utf-8")
    assert "Alpha page 1" in text and "Alpha page 3" in text and "committee approved the proposal" in " ".join(text.split())
    assert result.stats["ocrPages"] == 3
