"""Convert from PDF: images, HTML, text.

PDF to PowerPoint is put together by the script of the engine's worker from pages the engine
draws: tests/engine/slides.test.ts holds it. PDF to Word, PDF to Excel and PDF to PDF/A left the
application with step 4b of the local-processing plan (docs/17-phase-4-plan.md, section 6).
"""

from __future__ import annotations

import pytest
from PIL import Image, ImageStat

from conftest import HOST_ENV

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


def test_ocr_request_without_language_data_is_refused(run, scanned_pdf):
    error = run.fails("pdf-to-txt", [scanned_pdf], {"ocr": True}, env={"tessdata": None})
    # The engine does not read scans itself; without a reader handed to it, it names that.
    assert error.code == "TOOL_UNAVAILABLE" and error.detail["requires"] == "ocr"
