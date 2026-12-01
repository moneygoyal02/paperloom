"""Organize tools: merge, split, remove, extract, organize, rotate, page numbers, watermark, crop, repair."""

from __future__ import annotations

import pymupdf
import pytest
from PIL import Image, ImageChops, ImageStat

from conftest import A4, open_checked, page_count, page_texts


# --------------------------------------------------------------------------- merge


def test_merge_keeps_file_order_and_adds_bookmarks(run, text_pdf, second_pdf):
    result = run.run("merge-pdf", [text_pdf, second_pdf], {"fileBookmarks": True})
    texts = page_texts(result.path)
    assert len(texts) == 5
    assert "Alpha page 1" in texts[0] and "Alpha page 3" in texts[2]
    assert "Beta page 1" in texts[3] and "Beta page 2" in texts[4]
    outline = open_checked(result.path).get_toc(simple=True)
    assert [1, "report", 1] in outline and [1, "appendix", 4] in outline
    assert [2, "Introduction", 1] in outline and [2, "Appendix", 4] in outline
    assert result.stats["pages"] == 5


def test_merge_respects_reversed_order(run, text_pdf, second_pdf):
    texts = page_texts(run.run("merge-pdf", [second_pdf, text_pdf]).path)
    assert "Beta page 1" in texts[0] and "Alpha page 1" in texts[2]


def test_merge_needs_two_files(run, text_pdf):
    assert run.fails("merge-pdf", [text_pdf]).code == "INVALID_OPTIONS"


def test_merge_password_handling(run, text_pdf, encrypted_pdf):
    missing = run.fails("merge-pdf", [text_pdf, encrypted_pdf])
    assert missing.code == "PASSWORD_REQUIRED" and missing.detail["index"] == 1
    assert run.fails("merge-pdf", [text_pdf, encrypted_pdf], passwords={1: "nope"}).code == "WRONG_PASSWORD"
    merged = run.run("merge-pdf", [text_pdf, encrypted_pdf], passwords={1: "s3cret!"})
    assert page_count(merged.path) == 6


def test_merge_rejects_files_that_are_not_pdfs(run, text_pdf, fake_pdf, garbage_pdf):
    assert run.fails("merge-pdf", [text_pdf, fake_pdf]).code == "CORRUPT_FILE"
    assert run.fails("merge-pdf", [text_pdf, garbage_pdf]).code == "CORRUPT_FILE"


def test_merge_large_and_mixed_page_sizes(run, large_pdf, mixed_pdf):
    result = run.run("merge-pdf", [large_pdf, mixed_pdf])
    document = open_checked(result.path)
    assert document.page_count == 612
    assert "Large page 600" in document[599].get_text()
    assert abs(document[601].rect.width - 612.0) < 0.5  # second mixed page is US Letter
    document.close()


# --------------------------------------------------------------------------- split


def test_split_by_custom_ranges(run, text_pdf):
    result = run.run("split-pdf", [text_pdf], {"mode": "ranges", "ranges": "1-2, 3"})
    assert [page_count(path) for path in result.paths] == [2, 1]
    assert result.paths[0].name == "report-pages-1-2.pdf" and result.paths[1].name == "report-page-3.pdf"
    assert "Alpha page 3" in page_texts(result.paths[1])[0]


def test_split_ranges_as_objects_merged_into_one_file(run, text_pdf):
    result = run.run("split-pdf", [text_pdf], {"mode": "ranges", "ranges": [{"from": 3, "to": 3}, {"from": 1, "to": 1}], "mergeRanges": True})
    texts = page_texts(result.path)
    assert len(texts) == 2 and "Alpha page 3" in texts[0] and "Alpha page 1" in texts[1]


def test_split_fixed_and_each(run, mixed_pdf):
    fixed = run.run("split-pdf", [mixed_pdf], {"mode": "fixed", "every": 5})
    assert [page_count(path) for path in fixed.paths] == [5, 5, 2]
    each = run.run("split-pdf", [mixed_pdf], {"mode": "each"})
    assert len(each.paths) == 12 and all(page_count(path) == 1 for path in each.paths)


def test_split_by_maximum_size(run, photo_pdf):
    limit_kb = 1500
    result = run.run("split-pdf", [photo_pdf], {"mode": "size", "maxSize": limit_kb, "sizeUnit": "KB"})
    assert len(result.paths) >= 2
    assert sum(page_count(path) for path in result.paths) == 4
    oversized = [path for path in result.paths if path.stat().st_size > limit_kb * 1024]
    # A single page may exceed the limit only when it cannot be divided further.
    assert all(page_count(path) == 1 for path in oversized)


def test_split_by_bookmarks(run, text_pdf):
    result = run.run("split-pdf", [text_pdf], {"mode": "bookmarks"})
    assert [page_count(path) for path in result.paths] == [1, 2]


def test_split_validation(run, text_pdf, mixed_pdf):
    assert run.fails("split-pdf", [text_pdf], {"mode": "ranges", "ranges": "2-9"}).code == "INVALID_OPTIONS"
    assert run.fails("split-pdf", [text_pdf], {"mode": "ranges", "ranges": "abc"}).code == "INVALID_OPTIONS"
    assert run.fails("split-pdf", [text_pdf], {"mode": "ranges", "ranges": "1-3"}).code == "NOTHING_TO_DO"
    assert run.fails("split-pdf", [mixed_pdf], {"mode": "bookmarks"}).code == "NOTHING_TO_DO"


# --------------------------------------------------------------------------- remove / extract / organize


def test_remove_pages(run, mixed_pdf):
    result = run.run("remove-pages", [mixed_pdf], {"pages": "2, 5-7, 12"})
    texts = page_texts(result.path)
    assert len(texts) == 7
    assert [text.split("\n")[0] for text in texts] == [f"Mixed page {n}" for n in (1, 3, 4, 8, 9, 10, 11)]
    assert result.stats["removed"] == 5


def test_remove_pages_validation(run, text_pdf):
    assert run.fails("remove-pages", [text_pdf], {"pages": "1-3"}).code == "INVALID_OPTIONS"
    assert run.fails("remove-pages", [text_pdf], {"pages": ""}).code == "INVALID_OPTIONS"
    assert run.fails("remove-pages", [text_pdf], {"pages": "4"}).code == "INVALID_OPTIONS"


def test_extract_pages_in_requested_order(run, mixed_pdf):
    result = run.run("extract-pages", [mixed_pdf], {"pages": "9, 2-3, last"})
    assert [text.split("\n")[0] for text in page_texts(result.path)] == [f"Mixed page {n}" for n in (9, 2, 3, 12)]


def test_extract_pages_as_separate_files(run, text_pdf):
    result = run.run("extract-pages", [text_pdf], {"pages": "odd", "separate": True})
    assert [path.name for path in result.paths] == ["report-page-1.pdf", "report-page-3.pdf"]
    assert "Alpha page 3" in page_texts(result.paths[1])[0]


def test_organize_reorders_rotates_and_inserts_across_files(run, text_pdf, second_pdf):
    plan = [
        {"source": 1, "page": 2},
        {"source": 0, "page": 3, "rotate": 90},
        {"blank": True},
        {"source": 0, "page": 1},
        {"source": 0, "page": 1},
    ]
    result = run.run("organize-pdf", [text_pdf, second_pdf], {"pages": plan})
    document = open_checked(result.path)
    assert document.page_count == 5
    assert "Beta page 2" in document[0].get_text()
    assert "Alpha page 3" in document[1].get_text() and document[1].rotation == 90
    assert document[2].get_text().strip() == ""
    assert "Alpha page 1" in document[3].get_text() and "Alpha page 1" in document[4].get_text()
    document.close()


def test_organize_single_file_keeps_bookmarks(run, text_pdf):
    result = run.run("organize-pdf", [text_pdf], {"pages": [{"source": 0, "page": 3}, {"source": 0, "page": 2}, {"source": 0, "page": 1, "rotate": 180}]})
    document = open_checked(result.path)
    assert "Alpha page 3" in document[0].get_text() and document[2].rotation == 180
    assert any(entry[1] == "Results" for entry in document.get_toc(simple=True))
    document.close()


def test_organize_validation(run, text_pdf):
    assert run.fails("organize-pdf", [text_pdf], {"pages": [{"source": 0, "page": 9}]}).code == "INVALID_OPTIONS"
    assert run.fails("organize-pdf", [text_pdf], {"pages": [{"source": 2, "page": 1}]}).code == "INVALID_OPTIONS"
    assert run.fails("organize-pdf", [text_pdf], {"pages": []}).code == "INVALID_OPTIONS"
    assert run.fails("organize-pdf", [text_pdf], {"pages": [{"source": 0, "page": 1, "rotate": 45}]}).code == "INVALID_OPTIONS"


# --------------------------------------------------------------------------- rotate


def test_rotate_all_pages(run, rotated_pdf):
    result = run.run("rotate-pdf", [rotated_pdf], {"angle": 90})
    document = open_checked(result.path)
    assert [page.rotation for page in document] == [90, 180, 270, 0]
    document.close()


def test_rotate_only_landscape_pages(run, mixed_pdf):
    result = run.run("rotate-pdf", [mixed_pdf], {"angle": 270, "scope": "landscape"})
    document = open_checked(result.path)
    rotations = [page.rotation for page in document]
    assert rotations == [0, 0, 270, 0] * 3
    assert all(page.rect.height >= page.rect.width for page in document)  # everything is portrait now
    document.close()


def test_rotate_explicit_pages_in_several_files(run, text_pdf, second_pdf):
    rotations = [{"file": 0, "page": 2, "angle": 180}, {"file": 1, "page": 1, "angle": 90}]
    result = run.run("rotate-pdf", [text_pdf, second_pdf], {"rotations": rotations})
    assert [path.name for path in result.paths] == ["report-rotated.pdf", "appendix-rotated.pdf"]
    first, second = open_checked(result.paths[0]), open_checked(result.paths[1])
    assert [page.rotation for page in first] == [0, 180, 0]
    assert [page.rotation for page in second] == [90, 0]


def test_rotate_reports_when_nothing_matches(run, text_pdf):
    assert run.fails("rotate-pdf", [text_pdf], {"angle": 90, "scope": "landscape"}).code == "NOTHING_TO_DO"
    assert run.fails("rotate-pdf", [text_pdf], {"angle": 45}).code == "INVALID_OPTIONS"


# --------------------------------------------------------------------------- page numbers


def test_page_numbers_position_and_template(run, text_pdf):
    result = run.run("add-page-numbers", [text_pdf], {"template": "Page {n} of {p}", "position": "bottom-center", "fontSize": 12})
    document = open_checked(result.path)
    for index, page in enumerate(document):
        hits = page.search_for(f"Page {index + 1} of 3")
        assert len(hits) == 1
        box = hits[0]
        assert abs((box.x0 + box.x1) / 2 - A4[0] / 2) < 3
        assert box.y1 > A4[1] - 50
    document.close()


def test_page_numbers_cover_facing_and_range(run, mixed_pdf):
    options = {"position": "bottom-right", "coverPage": True, "facingPages": True, "firstNumber": 1, "toPage": 6, "template": "- {n} -", "margin": 30}
    result = run.run("add-page-numbers", [mixed_pdf], options)
    document = open_checked(result.path)

    def number_words(page):
        return [word for word in page.get_text("words") if word[1] > page.rect.height - 60]

    assert number_words(document[0]) == []  # the cover stays clean
    second = number_words(document[1])
    third = number_words(document[2])
    assert [word[4] for word in second] == ["-", "1", "-"] and [word[4] for word in third] == ["-", "2", "-"]
    assert second[0][0] < 40  # even page: mirrored to the left edge
    assert third[-1][2] > document[2].rect.width - 40
    assert [word[4] for word in number_words(document[5])] == ["-", "5", "-"]
    assert number_words(document[6]) == []  # outside the requested range
    document.close()


def test_page_numbers_on_rotated_pages_are_upright_at_the_visual_bottom(run, rotated_pdf):
    result = run.run("add-page-numbers", [rotated_pdf], {"template": "No. {n}", "position": "bottom-left", "margin": 24})
    document = open_checked(result.path)
    for index, page in enumerate(document):
        box = page.search_for(f"No. {index + 1}")[0]
        assert box.x0 < 60 and box.y1 > page.rect.height - 50
        assert "Rotation" in page.get_text()
    document.close()


def test_page_numbers_accept_non_latin_text(run, text_pdf):
    result = run.run("add-page-numbers", [text_pdf], {"template": "Страница {n} / 頁"})
    assert "Страница 2 / 頁" in page_texts(result.path)[1]


# --------------------------------------------------------------------------- watermark


def test_text_watermark_diagonal_on_every_page(run, text_pdf):
    result = run.run("add-watermark", [text_pdf], {"type": "text", "text": "CONFIDENTIAL", "rotation": 45, "opacity": 0.25, "fontSize": 60})
    document = open_checked(result.path)
    for page in document:
        lines = [line for block in page.get_text("dict")["blocks"] for line in block.get("lines", []) if "CONFIDENTIAL" in "".join(span["text"] for span in line["spans"])]
        assert len(lines) == 1
        direction = lines[0]["dir"]
        assert direction[0] > 0.6 and direction[1] < -0.6  # rises from lower-left to upper-right
        center = pymupdf.Rect(lines[0]["bbox"])
        assert abs((center.x0 + center.x1) / 2 - A4[0] / 2) < 25 and abs((center.y0 + center.y1) / 2 - A4[1] / 2) < 25
    document.close()


def test_watermark_mosaic_range_and_layer(run, text_pdf):
    result = run.run("add-watermark", [text_pdf], {"type": "text", "text": "DRAFT", "position": "mosaic", "fromPage": 2, "toPage": 2, "layer": "under", "fontSize": 30})
    texts = page_texts(result.path)
    assert texts[0].count("DRAFT") == 0 and texts[1].count("DRAFT") == 12 and texts[2].count("DRAFT") == 0


def test_image_watermark_is_embedded_once(run, mixed_pdf, images):
    result = run.run("add-watermark", [mixed_pdf], {"type": "image", "position": "bottom-right", "scale": 25, "opacity": 0.5}, assets={"watermark": images["png"]})
    document = open_checked(result.path)
    xrefs = {page.get_images()[0][0] for page in document}
    assert len(xrefs) == 1 and all(len(page.get_images()) == 1 for page in document)
    placed = document[0].get_image_rects(next(iter(xrefs)))[0]
    assert placed.x1 > A4[0] - 40 and placed.y1 > A4[1] - 40 and abs(placed.width - A4[0] * 0.25) < 2
    document.close()


def test_watermark_validation(run, text_pdf, fake_pdf):
    assert run.fails("add-watermark", [text_pdf], {"type": "text", "text": "   "}).code == "INVALID_OPTIONS"
    assert run.fails("add-watermark", [text_pdf], {"type": "image"}).code == "INVALID_OPTIONS"
    assert run.fails("add-watermark", [text_pdf], {"type": "image"}, assets={"watermark": fake_pdf}).code == "UNSUPPORTED_FILE"


# --------------------------------------------------------------------------- crop


def _render(page: pymupdf.Page) -> Image.Image:
    pixmap = page.get_pixmap(dpi=72, colorspace=pymupdf.csGRAY)
    return Image.frombytes("L", (pixmap.width, pixmap.height), pixmap.samples)


def _ink_bounds(image: Image.Image) -> tuple[int, int, int, int] | None:
    return ImageChops.invert(image).point(lambda value: 255 if value > 60 else 0).getbbox()


def test_crop_box_matches_the_visible_area_for_every_rotation(run, rotated_pdf):
    # Deliberately lopsided so a mirrored or swapped offset cannot go unnoticed.
    box = {"x": 0.04, "y": 0.07, "w": 0.83, "h": 0.74}
    result = run.run("crop-pdf", [rotated_pdf], {"mode": "box", "box": box})
    original = pymupdf.open(str(rotated_pdf))
    cropped = open_checked(result.path)
    for index in range(original.page_count):
        before, after = original[index], cropped[index]
        full = _render(before)
        left, top = round(full.width * box["x"]), round(full.height * box["y"])
        right, bottom = round(full.width * (box["x"] + box["w"])), round(full.height * (box["y"] + box["h"]))
        expected = full.crop((left, top, right, bottom))
        actual = _render(after)
        assert abs(actual.width - expected.width) <= 2 and abs(actual.height - expected.height) <= 2, f"page {index + 1} size"
        expected_ink, actual_ink = _ink_bounds(expected), _ink_bounds(actual)
        assert expected_ink is not None and actual_ink is not None, f"page {index + 1} is blank"
        assert all(abs(a - b) <= 3 for a, b in zip(expected_ink, actual_ink)), f"page {index + 1}: {expected_ink} vs {actual_ink}"
        difference = ImageStat.Stat(ImageChops.difference(expected, actual.resize(expected.size))).mean[0]
        assert difference < 4, f"page {index + 1} differs by {difference}"
        assert after.rotation == before.rotation
    original.close()
    cropped.close()


def test_crop_margins_and_scope(run, text_pdf):
    result = run.run("crop-pdf", [text_pdf], {"mode": "margins", "unit": "mm", "top": 20, "bottom": 20, "left": 10, "right": 10, "scope": "current", "currentPage": 2})
    document = open_checked(result.path)
    assert abs(document[1].rect.width - (A4[0] - 2 * 28.35)) < 0.5 and abs(document[1].rect.height - (A4[1] - 2 * 56.69)) < 0.5
    assert abs(document[0].rect.width - A4[0]) < 0.5
    document.close()


def test_crop_auto_trims_white_margins_without_losing_text(run, text_pdf):
    result = run.run("crop-pdf", [text_pdf], {"mode": "auto", "padding": 2, "unit": "mm"})
    document = open_checked(result.path)
    page = document[0]
    assert page.rect.width < A4[0] - 100 and page.rect.height < A4[1] - 300
    assert "Alpha page 1" in page.get_text() and "follow-up report in March" in page.get_text().replace("\n", " ")
    document.close()


def test_crop_validation(run, text_pdf):
    assert run.fails("crop-pdf", [text_pdf], {"mode": "box", "box": {"x": 0, "y": 0, "w": 1, "h": 1}}).code == "NOTHING_TO_DO"
    assert run.fails("crop-pdf", [text_pdf], {"mode": "box", "box": {"x": 0.5, "y": 0.5, "w": 0.001, "h": 0.001}}).code == "INVALID_OPTIONS"


# --------------------------------------------------------------------------- repair


def test_repair_rebuilds_a_destroyed_cross_reference_table(run, broken_xref_pdf):
    result = run.run("repair-pdf", [broken_xref_pdf])
    texts = page_texts(result.path)
    assert len(texts) == 3 and "Alpha page 2" in texts[1]
    assert result.stats["damageFound"] is True and result.stats["pages"] == 3


def test_repair_recovers_what_is_left_of_a_truncated_file(run, truncated_pdf):
    result = run.run("repair-pdf", [truncated_pdf])
    document = open_checked(result.path)
    assert 1 <= document.page_count <= 12
    assert "Mixed page 1" in document[0].get_text()
    assert result.stats["damageFound"] is True
    document.close()


def test_repair_reports_healthy_files_honestly(run, text_pdf):
    result = run.run("repair-pdf", [text_pdf])
    assert result.stats["damageFound"] is False
    assert any("No structural damage" in note for note in result.notes)
    assert page_count(result.path) == 3


@pytest.mark.parametrize("fixture_name", ["garbage_pdf", "fake_pdf"])
def test_repair_gives_up_clearly_on_unrecoverable_files(run, request, fixture_name):
    error = run.fails("repair-pdf", [request.getfixturevalue(fixture_name)])
    assert error.code == "UNRECOVERABLE"


def test_repair_asks_for_the_password_of_protected_files(run, encrypted_pdf):
    assert run.fails("repair-pdf", [encrypted_pdf]).code == "PASSWORD_REQUIRED"
    assert page_count(run.run("repair-pdf", [encrypted_pdf], passwords={0: "s3cret!"}).path, "s3cret!") == 3
