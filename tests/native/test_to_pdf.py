"""Convert to PDF: images and plain text.

Word, Excel, PowerPoint and EPUB to PDF are the work of a module of their own, which is not in
the program these tests run: tests/engine/office.test.ts and tests/engine/book.test.ts hold them.
HTML to PDF is the browser's own printing: tests/engine/html-print.test.ts and tests/ui.
"""

from __future__ import annotations

import unicodedata

from PIL import Image

from conftest import A4, open_checked, page_count, page_texts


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
