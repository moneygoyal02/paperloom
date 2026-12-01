"""Optimize tools: compress, optimize, flatten, remove metadata, linearize."""

from __future__ import annotations

import pikepdf
import pymupdf

from conftest import open_checked, page_count, page_texts


def _expanded_bytes(path, password: str = "") -> bytes:
    """The whole file with every stream decoded, so hidden strings cannot escape a byte search."""
    target = path.with_suffix(".qdf.pdf")
    with pikepdf.open(path, password=password) as pdf:
        pdf.save(target, qdf=True, object_stream_mode=pikepdf.ObjectStreamMode.disable, stream_decode_level=pikepdf.StreamDecodeLevel.all, encryption=False)
    return target.read_bytes()


# --------------------------------------------------------------------------- compress


def test_compress_levels_shrink_an_image_heavy_pdf(run, photo_pdf):
    original = photo_pdf.stat().st_size
    sizes = {}
    for level in ("low", "recommended", "extreme"):
        result = run.run("compress-pdf", [photo_pdf], {"level": level})
        sizes[level] = result.path.stat().st_size
        document = open_checked(result.path)
        assert document.page_count == 4 and "Photo page 1" in document[0].get_text()
        document.close()
        entry = result.entries[0]
        assert entry["reduced"] is True and entry["originalSize"] == original
        assert abs(entry["savedPercent"] - (original - sizes[level]) * 100 / original) < 0.2
    assert sizes["extreme"] < sizes["recommended"] < sizes["low"] < original
    assert sizes["recommended"] < original * 0.6


def test_compress_actually_downsamples_images(run, photo_pdf):
    result = run.run("compress-pdf", [photo_pdf], {"level": "extreme"})
    document = open_checked(result.path)
    xref = document[0].get_images()[0][0]
    image = document.extract_image(xref)
    assert image["width"] < 1000  # 2400 px wide originally, shown 6.3 inches wide
    document.close()


def test_compress_says_so_when_nothing_can_be_gained(run, photo_pdf):
    first = run.run("compress-pdf", [photo_pdf], {"level": "low"})
    # Every save stores a new random file identifier, which moves the size by a byte or two.
    # That must never be reported as a saving, however often the file is fed back in.
    for _ in range(5):
        error = run.fails("compress-pdf", [first.path], {"level": "low"})
        assert error.code == "NOTHING_TO_DO" and "already compressed" in error.message


def test_compress_does_not_count_rewrite_noise_as_a_saving():
    from pdfengine.optimize import _is_smaller

    assert _is_smaller(1_000_000, 990_000)
    assert not _is_smaller(1_000_000, 999_999)  # one byte: a different file identifier, not compression
    assert not _is_smaller(1_000_000, 999_500)  # would be reported as "0.0% smaller"
    assert _is_smaller(1_000_000, 999_000)
    assert not _is_smaller(2_000, 1_990)  # small files: the fixed floor applies
    assert _is_smaller(2_000, 1_900)
    assert not _is_smaller(1_000, 1_000)
    assert not _is_smaller(1_000, 1_200)


def test_compress_batch_returns_unshrinkable_files_unchanged_and_flagged(run, photo_pdf, text_pdf):
    already = run.run("compress-pdf", [text_pdf], {"level": "recommended"}).path  # text only: nothing left to gain afterwards
    result = run.run("compress-pdf", [photo_pdf, already], {"level": "recommended"})
    assert [entry["reduced"] for entry in result.entries] == [True, False]
    assert result.paths[1].read_bytes() == already.read_bytes()
    assert result.entries[1]["savedPercent"] == 0
    assert any("returned unchanged" in note for note in result.notes)


def test_compress_keeps_password_protection(run, encrypted_pdf):
    result = run.run("compress-pdf", [encrypted_pdf], passwords={0: "s3cret!"})
    locked = pymupdf.open(str(result.path))
    assert locked.needs_pass and locked.authenticate("s3cret!")
    assert "Alpha page 1" in locked[0].get_text()
    locked.close()


def test_compress_large_document(run, large_pdf):
    result = run.run("compress-pdf", [large_pdf], {"level": "recommended"})
    assert page_count(result.path) == 600


# --------------------------------------------------------------------------- optimize


def test_optimize_applies_each_requested_action(run, photo_pdf, text_pdf):
    options = {"imageDpi": 72, "imageQuality": 40, "grayscale": True, "removeMetadata": True, "removeBookmarks": True, "linearize": True}
    result = run.run("optimize-pdf", [photo_pdf], options)
    document = open_checked(result.path)
    image = document.extract_image(document[0].get_images()[0][0])
    assert image["colorspace"] == 1 and image["width"] < 700
    document.close()
    with pikepdf.open(result.path) as pdf:
        assert pdf.is_linearized
    assert result.stats["outputSize"] < result.stats["originalSize"] * 0.3
    assert "Linearized for fast web view" in result.stats["actions"]

    cleaned = run.run("optimize-pdf", [text_pdf], {"imageDpi": 0, "removeMetadata": True, "removeBookmarks": True})
    document = open_checked(cleaned.path)
    assert document.get_toc() == [] and not document.metadata.get("author")
    assert "Alpha page 2" in document[1].get_text()
    document.close()


def test_optimize_can_leave_content_untouched(run, text_pdf):
    result = run.run("optimize-pdf", [text_pdf], {"imageDpi": 0, "subsetFonts": False, "removeThumbnails": False})
    document = open_checked(result.path)
    assert document.metadata["author"] == "Dana Whitfield" and len(document.get_toc()) == 3
    document.close()


# --------------------------------------------------------------------------- flatten


def test_flatten_turns_annotations_into_page_content(run, annotated_pdf):
    before = pymupdf.open(str(annotated_pdf))
    assert sum(1 for _ in before[0].annots()) == 3
    before.close()
    result = run.run("flatten-pdf", [annotated_pdf])
    document = open_checked(result.path)
    assert sum(1 for _ in document[0].annots()) == 0
    assert "Reviewer comment" in document[0].get_text()
    assert len(document[0].get_drawings()) >= 1  # the highlight is now ordinary page content
    assert result.stats["annotations"] == 3
    document.close()


def test_flatten_form_fields_keeps_their_values_visible(run, form_pdf):
    filled = run.run("fill-pdf-forms", [form_pdf], {"values": {"full_name": "Grace Hopper"}}).path
    result = run.run("flatten-pdf", [filled], {"forms": True, "annotations": False})
    document = open_checked(result.path)
    assert sum(1 for _ in document[0].widgets()) == 0
    assert "Grace Hopper" in document[0].get_text()
    document.close()


def test_flatten_to_images_removes_selectable_text(run, text_pdf):
    result = run.run("flatten-pdf", [text_pdf], {"rasterize": True, "dpi": 120})
    document = open_checked(result.path)
    assert document.page_count == 3
    assert all(page.get_text().strip() == "" and len(page.get_images()) == 1 for page in document)
    assert abs(document[0].rect.width - 595.28) < 0.5
    document.close()


def test_flatten_reports_when_there_is_nothing_to_flatten(run, text_pdf):
    assert run.fails("flatten-pdf", [text_pdf]).code == "NOTHING_TO_DO"
    assert run.fails("flatten-pdf", [text_pdf], {"forms": False, "annotations": False}).code == "INVALID_OPTIONS"


# --------------------------------------------------------------------------- metadata


def test_remove_metadata_wipes_info_and_xmp_physically(run, text_pdf):
    assert b"Dana Whitfield" in _expanded_bytes(text_pdf)
    result = run.run("remove-metadata", [text_pdf])
    document = open_checked(result.path)
    assert not any(document.metadata.get(key) for key in ("title", "author", "subject", "keywords", "creator", "producer"))
    assert not (document.get_xml_metadata() or "").strip()
    assert "Alpha page 3" in document[2].get_text() and len(document.get_toc()) == 3
    document.close()
    expanded = _expanded_bytes(result.path)
    assert b"Dana Whitfield" not in expanded and b"Annual Report" not in expanded and b"secret, internal" not in expanded
    assert result.stats["removed"]["Author"] == "Dana Whitfield"

    again = run.fails("remove-metadata", [result.path])
    assert again.code == "NOTHING_TO_DO"


def test_remove_metadata_can_drop_attachments(run, text_pdf, tmp_path):
    with_attachment = tmp_path / "with-attachment.pdf"
    document = pymupdf.open(str(text_pdf))
    document.embfile_add("payroll.csv", b"name,salary\nDana,100000\n")
    document.save(str(with_attachment))
    document.close()
    kept = run.run("remove-metadata", [with_attachment], {"attachments": False})
    assert pymupdf.open(str(kept.path)).embfile_count() == 1
    dropped = run.run("remove-metadata", [with_attachment], {"attachments": True})
    assert pymupdf.open(str(dropped.path)).embfile_count() == 0
    assert b"Dana,100000" not in _expanded_bytes(dropped.path)


# --------------------------------------------------------------------------- linearize


def test_linearize_produces_fast_web_view_files(run, text_pdf, large_pdf):
    with pikepdf.open(text_pdf) as pdf:
        assert not pdf.is_linearized
    result = run.run("linearize-pdf", [text_pdf, large_pdf])
    for path, pages in zip(result.paths, (3, 600)):
        with pikepdf.open(path) as pdf:
            assert pdf.is_linearized and len(pdf.pages) == pages
    assert "Alpha page 1" in page_texts(result.paths[0])[0]
    # In a linearized file the first page's objects come before the main cross-reference table.
    head = result.paths[1].read_bytes()[:2048]
    assert b"/Linearized" in head


def test_linearize_keeps_encryption(run, encrypted_pdf):
    result = run.run("linearize-pdf", [encrypted_pdf], passwords={0: "s3cret!"})
    with pikepdf.open(result.path, password="s3cret!") as pdf:
        assert pdf.is_linearized and pdf.is_encrypted
    assert run.fails("linearize-pdf", [encrypted_pdf]).code == "PASSWORD_REQUIRED"
