"""Convert to PDF: images, Word, Excel, PowerPoint, HTML (basic renderer), TXT, EPUB."""

from __future__ import annotations

import re
import shutil
import unicodedata
from pathlib import Path

import pymupdf
import pytest
from PIL import Image

from conftest import A4, HOST_ENV, Runner, open_checked, page_count, page_texts

needs_libreoffice = pytest.mark.skipif(not HOST_ENV["soffice"], reason="LibreOffice is not installed")
NO_LIBREOFFICE = {"soffice": None}
NOTHING_INSTALLED = {"soffice": None, "chrome": None}


def _flat(texts: list[str]) -> str:
    """Whitespace-normalised text with typographic ligatures (such as the ff glyph) expanded."""
    return " ".join(unicodedata.normalize("NFKC", " ".join(texts)).split())


# --------------------------------------------------------------------------- images


def test_jpg_fit_uses_the_image_resolution(run, images):
    result = run.run("jpg-to-pdf", [images["jpg"]], {"pageSize": "fit"})
    document = open_checked(result.path)
    page = document[0]
    assert abs(page.rect.width - 1200 * 72 / 150) < 0.5 and abs(page.rect.height - 800 * 72 / 150) < 0.5
    embedded = document.extract_image(page.get_images()[0][0])
    assert embedded["ext"] == "jpeg" and embedded["image"] == images["jpg"].read_bytes()  # embedded without recompression
    document.close()


def test_jpg_on_a4_with_margin_and_automatic_orientation(run, images):
    result = run.run("jpg-to-pdf", [images["jpg"]], {"pageSize": "a4", "margin": "big", "orientation": "auto"})
    document = open_checked(result.path)
    page = document[0]
    assert abs(page.rect.width - A4[1]) < 0.5 and abs(page.rect.height - A4[0]) < 0.5  # landscape picture -> landscape page
    placed = page.get_image_rects(page.get_images()[0][0])[0]
    assert placed.x0 >= 49.9 and placed.y0 >= 49.9 and placed.x1 <= A4[1] - 49.9 and placed.y1 <= A4[0] - 49.9
    assert abs(placed.width / placed.height - 1.5) < 0.01
    document.close()


def test_phone_photo_is_shown_upright(run, images):
    """The file is stored sideways (EXIF orientation 6); the green band must end up on the right."""
    result = run.run("jpg-to-pdf", [images["exif"]], {"pageSize": "fit"})
    document = open_checked(result.path)
    page = document[0]
    assert abs(page.rect.width - 600) < 1 and abs(page.rect.height - 800) < 1
    pixmap = page.get_pixmap(dpi=36)
    picture = Image.frombytes("RGB", (pixmap.width, pixmap.height), pixmap.samples)
    right = picture.getpixel((picture.width - 20, picture.height // 2))
    left = picture.getpixel((20, picture.height // 2))
    assert right[1] > 120 and right[0] < 90, f"expected green on the right, got {right}"
    assert min(left) > 200, f"expected white on the left, got {left}"
    document.close()


def test_many_image_types_merge_into_one_pdf(run, images):
    order = ["png", "gif", "webp", "tiff", "jpg"]
    result = run.run("png-to-pdf", [images[name] for name in order], {"pageSize": "a4", "orientation": "portrait", "margin": "small"})
    document = open_checked(result.path)
    assert document.page_count == 7  # the TIFF holds three pages
    assert all(len(page.get_images()) == 1 for page in document)
    assert all(abs(page.rect.width - A4[0]) < 0.5 for page in document)
    assert document[0].get_images(full=True)[0][1] > 0  # the PNG keeps its transparency mask
    document.close()


def test_images_can_become_separate_pdfs(run, images):
    result = run.run("jpg-to-pdf", [images["jpg"], images["tiff"]], {"merge": False})
    assert [path.name for path in result.paths] == ["landscape.pdf", "fax.pdf"]
    assert [page_count(path) for path in result.paths] == [1, 3]


def test_broken_images_are_reported(run, images, fake_pdf):
    assert run.fails("jpg-to-pdf", [images["jpg"], images["broken"]]).code == "CORRUPT_FILE"
    assert run.fails("png-to-pdf", [fake_pdf]).code == "CORRUPT_FILE"


# --------------------------------------------------------------------------- office documents


@needs_libreoffice
def test_word_to_pdf_with_libreoffice(run, docx_file):
    result = run.run("word-to-pdf", [docx_file])
    assert result.entries[0]["engine"] == "libreoffice"
    document = open_checked(result.path)
    text = _flat([page.get_text() for page in document])
    assert document.page_count == 2
    assert "Project Proposal" in text and "Zephyr initiative" in text and "48000" in text and "Second page" in text
    assert len(document[0].get_images()) == 1
    fonts = {font[3] for page in document for font in page.get_fonts()}
    assert fonts, "text must stay real text, not an image"
    document.close()


@needs_libreoffice
def test_office_conversion_from_a_deeply_nested_job_folder(tmp_path, docx_file, pptx_file):
    """LibreOffice builds a deep tree inside its profile folder. Placed below a long job path, that
    tree exceeded the 260 character limit on Windows and LibreOffice silently failed to start, so
    every conversion fell back to the basic converter. The profile now lives on a short path."""
    deep = tmp_path
    while len(str(deep)) < 200:
        deep = deep / "a-long-folder-name-like-a-job-id"
    deep.mkdir(parents=True, exist_ok=True)
    runner = Runner(deep)
    for tool, source in (("word-to-pdf", docx_file), ("powerpoint-to-pdf", pptx_file)):
        result = runner.run(tool, [source])
        assert result.entries[0]["engine"] == "libreoffice", result.notes
        assert not result.notes


@needs_libreoffice
def test_files_of_one_task_share_a_libreoffice_profile_that_stays_hardened(run, docx_file, tmp_path, monkeypatch):
    """Building a profile takes most of LibreOffice's start-up time, so a task builds one for all of
    its files. LibreOffice rewrites the profile's settings when it exits; the protections written
    before the first run (no macros, no external links) must still be there for the second file."""
    from pdfengine import to_pdf

    seen: list[tuple[Path, str]] = []
    convert = to_pdf._libreoffice_convert

    def spy(job, soffice, profile, staged, output, family):
        seen.append((profile, (profile / "user" / "registrymodifications.xcu").read_text(encoding="utf-8")))
        convert(job, soffice, profile, staged, output, family)

    monkeypatch.setattr(to_pdf, "_libreoffice_convert", spy)
    twin = tmp_path / "another-folder" / docx_file.name
    twin.parent.mkdir()
    shutil.copyfile(docx_file, twin)
    result = run.run("word-to-pdf", [docx_file, twin])

    assert [entry["engine"] for entry in result.entries] == ["libreoffice", "libreoffice"], result.notes
    assert len(seen) == 2 and seen[0][0] == seen[1][0], "the second file did not reuse the profile of the first"
    before_second_file = seen[1][1]
    assert len(before_second_file) > len(seen[0][1]), "LibreOffice did not write its settings back"
    for setting, value in (("MacroSecurityLevel", "3"), ("DisableMacrosExecution", "true"), ("BlockUntrustedRefererLinks", "true")):
        assert re.search(rf'oor:name="{setting}"[^>]*>\s*<value[^>]*>{value}</value>', before_second_file), f"{setting} was lost"
    assert not seen[0][0].exists(), "the profile was not removed when the task ended"


@needs_libreoffice
def test_excel_to_pdf_with_libreoffice(run, xlsx_file):
    result = run.run("excel-to-pdf", [xlsx_file], {"fitSheetOnPage": True})
    text = _flat(page_texts(result.path))
    assert "Engineering" in text and "Marketing" in text and "Figures are provisional" in text and "Platform" in text
    assert page_count(result.path) == 2  # one page per sheet


@needs_libreoffice
def test_powerpoint_to_pdf_with_libreoffice(run, pptx_file):
    result = run.run("powerpoint-to-pdf", [pptx_file])
    document = open_checked(result.path)
    assert document.page_count == 3
    assert "Kickoff Meeting" in document[0].get_text() and "Milestones and owners" in document[1].get_text()
    assert abs(document[0].rect.width / document[0].rect.height - 4 / 3) < 0.01
    assert len(document[2].get_images()) == 1
    document.close()


@pytest.mark.parametrize("env", [NO_LIBREOFFICE, NOTHING_INSTALLED], ids=["chromium", "mupdf"])
def test_word_to_pdf_builtin_converter(run, docx_file, env):
    result = run.run("word-to-pdf", [docx_file], env=env)
    text = _flat(page_texts(result.path))
    assert "Project Proposal" in text and "Zephyr initiative" in text and "48000" in text and "bold emphasis" in text
    assert any("built-in converter" in note for note in result.notes)
    assert result.entries[0]["engine"] in {"chromium", "mupdf"}


@pytest.mark.parametrize("env", [NO_LIBREOFFICE, NOTHING_INSTALLED], ids=["chromium", "mupdf"])
def test_excel_to_pdf_builtin_converter(run, xlsx_file, csv_file, env):
    result = run.run("excel-to-pdf", [xlsx_file, csv_file], env=env)
    workbook_text = _flat(page_texts(result.paths[0]))
    assert "Engineering" in workbook_text and "131500.5" in workbook_text and "5.2%" in workbook_text and "Headcount" in workbook_text
    csv_text = _flat(page_texts(result.paths[1]))
    assert "Göteborg" in csv_text and "José Pérez" in csv_text and "78" in csv_text


def test_powerpoint_to_pdf_builtin_converter(run, pptx_file):
    result = run.run("powerpoint-to-pdf", [pptx_file], env=NO_LIBREOFFICE)
    document = open_checked(result.path)
    assert document.page_count == 3
    first, second = _flat([document[0].get_text()]), _flat([document[1].get_text()])
    assert "Kickoff Meeting" in first and "Orion programme" in first
    assert "Agenda" in second and "Goals for the quarter" in second and "Milestones and owners" in second
    assert len(document[2].get_images()) == 1
    assert abs(document[0].rect.width - 720) < 1 and abs(document[0].rect.height - 540) < 1
    document.close()


@needs_libreoffice
def test_csv_goes_through_the_spreadsheet_converter(run, csv_file):
    text = _flat(page_texts(run.run("excel-to-pdf", [csv_file]).path))
    assert "Göteborg" in text and "Sevilla" in text


def test_office_input_validation(run, docx_file, fake_pdf, tmp_path):
    assert run.fails("excel-to-pdf", [docx_file]).code == "UNSUPPORTED_FILE"
    pretend = tmp_path / "pretend.docx"
    pretend.write_text("not a zip container")
    assert run.fails("word-to-pdf", [pretend]).code == "CORRUPT_FILE"
    legacy = tmp_path / "legacy.doc"
    legacy.write_bytes(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 2048)
    unavailable = run.fails("word-to-pdf", [legacy], env=NO_LIBREOFFICE)
    assert unavailable.code == "TOOL_UNAVAILABLE" and unavailable.detail["requires"] == "libreoffice"


@needs_libreoffice
def test_damaged_office_file_fails_cleanly(run, docx_file, tmp_path):
    damaged = tmp_path / "damaged.pptx"
    damaged.write_bytes(docx_file.read_bytes()[:700])
    assert run.fails("powerpoint-to-pdf", [damaged]).code in {"CONVERSION_FAILED", "CORRUPT_FILE"}


# --------------------------------------------------------------------------- html (fallback renderer)


def test_basic_html_renderer(run, html_file):
    result = run.run("html-to-pdf", [html_file], {"pageSize": "letter", "orientation": "landscape"})
    document = open_checked(result.path)
    text = _flat([page.get_text() for page in document])
    assert "Release notes" in text and "Kestrel renderer" in text and "Export" in text
    assert "should not appear" not in text
    assert abs(document[0].rect.width - 792) < 0.5
    assert any("basic built-in engine" in note for note in result.notes)
    document.close()


def test_basic_html_renderer_from_pasted_markup(run):
    result = run.run("html-to-pdf", [], {"html": "<h1>Pasted</h1><p>Inline <b>markup</b> works.</p>", "outputName": "pasted"})
    assert result.path.name == "pasted.pdf" and "Inline markup works." in _flat(page_texts(result.path))
    assert run.fails("html-to-pdf", [], {"html": "   "}).code == "EMPTY_FILE"


# --------------------------------------------------------------------------- text


def test_txt_to_pdf_wraps_paginates_and_keeps_unicode(run, txt_file):
    result = run.run("txt-to-pdf", [txt_file], {"font": "sans", "fontSize": 11, "margin": 20})
    document = open_checked(result.path)
    texts = [page.get_text() for page in document]
    joined = "\n".join(texts)
    assert document.page_count >= 3
    assert "Meeting notes" in texts[0] and "Line number 139" in joined
    assert "Кириллица" in joined and "日本語" in joined and "Ελληνικά" in joined
    assert joined.count("word") >= 120  # the long line survived wrapping
    right_edge = A4[0] - 20 * 72 / 25.4
    assert all(word[2] <= right_edge + 1 for page in document for word in page.get_text("words"))
    before = next(index for index, text in enumerate(texts) if "Before the break" in text)
    after = next(index for index, text in enumerate(texts) if "After the break" in text)
    assert after == before + 1  # a form feed starts a new page
    document.close()


def test_txt_to_pdf_handles_legacy_encodings_and_empty_files(run, tmp_path):
    legacy = tmp_path / "menu.txt"
    legacy.write_bytes("Café crème à 3 €".encode("cp1252"))
    assert "Café crème à 3 €" in _flat(page_texts(run.run("txt-to-pdf", [legacy]).path))
    utf16 = tmp_path / "wide.txt"
    utf16.write_text("Wide characters", encoding="utf-16")
    assert "Wide characters" in page_texts(run.run("txt-to-pdf", [utf16]).path)[0]
    empty = tmp_path / "empty.txt"
    empty.write_text("  \n\n")
    assert run.fails("txt-to-pdf", [empty]).code == "EMPTY_FILE"


# --------------------------------------------------------------------------- epub


def test_epub_to_pdf_keeps_text_metadata_and_bookmarks(run, epub_file):
    result = run.run("epub-to-pdf", [epub_file], {"pageSize": "a5", "fontSize": 12})
    document = open_checked(result.path)
    text = _flat([page.get_text() for page in document])
    assert document.page_count >= 2
    assert "lighthouse keeper counted the ships" in text and "the fog had lifted" in text
    assert abs(document[0].rect.width - 419.53) < 0.5
    assert document.metadata["title"] == "The Lighthouse" and document.metadata["author"] == "Mara Voss"
    assert [entry[1] for entry in document.get_toc(simple=True)] == ["Chapter One", "Chapter Two"]
    document.close()


def test_epub_font_size_changes_the_page_count(run, epub_file):
    small = page_count(run.run("epub-to-pdf", [epub_file], {"fontSize": 8}).path)
    large = page_count(run.run("epub-to-pdf", [epub_file], {"fontSize": 18}).path)
    assert large > small


def test_epub_validation(run, fake_pdf, docx_file, tmp_path):
    assert run.fails("epub-to-pdf", [fake_pdf]).code == "CORRUPT_FILE"
    not_a_book = tmp_path / "document.epub"
    not_a_book.write_bytes(docx_file.read_bytes())
    assert run.fails("epub-to-pdf", [not_a_book]).code in {"CORRUPT_FILE", "EMPTY_FILE"}
