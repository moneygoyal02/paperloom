"""Edit tools: elements placed on pages, markup, annotations and form filling."""

from __future__ import annotations

import base64

import pymupdf
import pytest

from conftest import A4, open_checked


def _data_url(path) -> str:
    return "data:image/png;base64," + base64.b64encode(path.read_bytes()).decode("ascii")


def _find(page: pymupdf.Page, phrase: str) -> pymupdf.Rect:
    hits = page.search_for(phrase)
    assert hits, f"“{phrase}” not found on page {page.number + 1}"
    return hits[0]


# --------------------------------------------------------------------------- edit-pdf


def _every_element_type(run, text_pdf, signature_png, *, erase: bool):
    source = pymupdf.open(str(text_pdf))
    heading = _find(source[0], "Alpha page 1")
    body = _find(source[0], "Quarterly revenue")
    source.close()
    width, height = A4
    elements = [
        {"type": "erase", "page": 1, "x": (heading.x0 - 2) / width, "y": (heading.y0 - 2) / height, "w": (heading.width + 4) / width, "h": (heading.height + 4) / height},
        {"type": "text", "page": 1, "x": 0.2, "y": 0.5, "text": "Hello Edit\nSecond line", "fontSize": 18, "color": "#cc0000", "fontFamily": "serif", "bold": True},
        {"type": "rect", "page": 1, "x": 0.1, "y": 0.6, "w": 0.2, "h": 0.1, "stroke": "#0044cc", "fill": "#ddeeff", "strokeWidth": 2},
        {"type": "ellipse", "page": 1, "x": 0.4, "y": 0.6, "w": 0.2, "h": 0.1, "stroke": "#008800", "strokeWidth": 3},
        {"type": "line", "page": 1, "x1": 0.1, "y1": 0.75, "x2": 0.5, "y2": 0.75, "stroke": "#000000", "strokeWidth": 1.5},
        {"type": "arrow", "page": 1, "x1": 0.1, "y1": 0.8, "x2": 0.5, "y2": 0.85, "stroke": "#aa00aa", "strokeWidth": 2},
        {"type": "ink", "page": 1, "strokes": [[[0.6, 0.7], [0.65, 0.72], [0.7, 0.69], [0.75, 0.74]], [[0.8, 0.8]]], "color": "#111111", "strokeWidth": 2},
        {"type": "image", "page": 1, "x": 0.6, "y": 0.5, "w": 0.3, "h": 0.085, "dataUrl": _data_url(signature_png)},
        {"type": "highlight", "page": 1, "x": (body.x0 - 1) / width, "y": (body.y0 - 1) / height, "w": (body.width + 2) / width, "h": (body.height + 2) / height},
        {"type": "note", "page": 2, "x": 0.8, "y": 0.1, "text": "Please double-check this page"},
    ]
    if not erase:
        elements = elements[1:]
    result = run.run("edit-pdf", [text_pdf], {"elements": elements})
    document = open_checked(result.path)
    first = document[0]
    text = first.get_text()
    if erase:
        assert "Alpha page 1" not in text, "erased text must be gone from the file"
    else:
        assert "Alpha page 1" in text
    assert "Quarterly revenue" in text
    placed = _find(first, "Hello Edit")
    assert abs(placed.x0 - 0.2 * width) < 2 and abs(placed.y0 - 0.5 * height) < 5
    second_line = _find(first, "Second line")
    assert abs((second_line.y0 - placed.y0) - 18 * 1.2) < 1.5
    span = next(span for block in first.get_text("dict")["blocks"] for line in block.get("lines", []) for span in line["spans"] if "Hello Edit" in span["text"])
    assert span["color"] == 0xCC0000 and abs(span["size"] - 18) < 0.1
    # The serif bold face of the standard 14 fonts: named "Times-Bold" where a reader brings it
    # itself, and after the font that stands in for it ("NimbusRoman-Bold") where it is in the file.
    assert ("Roman" in span["font"] or "Times" in span["font"]) and "Bold" in span["font"]

    drawings = first.get_drawings()
    fills = {tuple(round(channel, 2) for channel in drawing["fill"]) for drawing in drawings if drawing.get("fill")}
    strokes = {tuple(round(channel, 2) for channel in drawing["color"]) for drawing in drawings if drawing.get("color")}
    assert (0.87, 0.93, 1.0) in fills and (0.67, 0.0, 0.67) in fills  # rectangle fill and arrow head
    assert {(0.0, 0.27, 0.8), (0.0, 0.53, 0.0), (0.0, 0.0, 0.0), (0.67, 0.0, 0.67), (0.07, 0.07, 0.07)} <= strokes
    images = first.get_images(full=True)
    assert len(images) == 1 and images[0][1] > 0  # the signature keeps its transparency
    box = first.get_image_rects(images[0][0])[0]
    assert abs(box.x0 - 0.6 * width) < 1 and abs(box.width - 0.3 * width) < 1 and abs(box.height - 0.085 * height) < 1
    first_annotations = list(first.annots())
    assert [annotation.type[1] for annotation in first_annotations] == ["Highlight"]
    highlight = first_annotations[0]
    assert abs(highlight.rect.y0 - body.y0) < 3 and abs(highlight.rect.y1 - body.y1) < 3
    second = document[1]
    notes = list(second.annots())
    assert len(notes) == 1 and notes[0].type[1] == "Text" and notes[0].info["content"] == "Please double-check this page"
    assert result.stats["applied"] == len(elements)
    assert result.stats["elements"]["text"] == 1 and result.stats["elements"]["note"] == 1
    document.close()


def test_edit_pdf_applies_every_element_type(run, text_pdf, signature_png):
    _every_element_type(run, text_pdf, signature_png, erase=True)


def test_edit_pdf_applies_every_element_type_without_the_eraser(run, text_pdf, signature_png):
    # The eraser takes content out of the page, which only the engine of the server does so far.
    # Everything else an edited page can get is the same job without it, for both engines.
    _every_element_type(run, text_pdf, signature_png, erase=False)


def test_added_text_lands_where_the_user_sees_it_on_rotated_pages(run, rotated_pdf):
    elements = [{"type": "text", "page": number, "x": 0.1, "y": 0.2, "text": f"Stamp {number}", "fontSize": 16} for number in range(1, 5)]
    result = run.run("add-text", [rotated_pdf], {"elements": elements})
    original = pymupdf.open(str(rotated_pdf))
    document = open_checked(result.path)
    for index, page in enumerate(document):
        visible = original[index].rect
        assert abs(page.rect.width - visible.width) < 0.5 and abs(page.rect.height - visible.height) < 0.5
        stamp = _find(page, f"Stamp {index + 1}")
        assert abs(stamp.x0 - 0.1 * visible.width) < 2 and abs(stamp.y0 - 0.2 * visible.height) < 5
        assert stamp.width > stamp.height * 2, "the text must read horizontally"
        before = original[index].get_pixmap(dpi=36, colorspace=pymupdf.csGRAY)
        after = page.get_pixmap(dpi=36, colorspace=pymupdf.csGRAY)
        assert (before.width, before.height) == (after.width, after.height)
    document.close()
    original.close()


def test_element_validation(run, text_pdf):
    assert run.fails("add-text", [text_pdf], {"elements": []}).code == "NOTHING_TO_DO"
    assert run.fails("add-text", [text_pdf], {"elements": [{"type": "text", "page": 1, "x": 0.1, "y": 0.1, "text": "   "}]}).code == "NOTHING_TO_DO"
    assert run.fails("add-text", [text_pdf], {"elements": [{"type": "rect", "page": 1, "x": 0, "y": 0, "w": 0.1, "h": 0.1}]}).code == "INVALID_OPTIONS"
    assert run.fails("add-text", [text_pdf], {"elements": [{"type": "text", "page": 9, "x": 0, "y": 0, "text": "x"}]}).code == "INVALID_OPTIONS"
    assert run.fails("add-text", [text_pdf], {"elements": [{"type": "text", "page": 1, "x": "left", "y": 0, "text": "x"}]}).code == "INVALID_OPTIONS"
    assert run.fails("add-images", [text_pdf], {"elements": [{"type": "image", "page": 1, "x": 0, "y": 0, "w": 0.2, "h": 0.2, "dataUrl": "data:image/png;base64,AAAA"}]}).code == "UNSUPPORTED_FILE"
    assert run.fails("draw-on-pdf", [text_pdf], {"elements": [{"type": "ink", "page": 1, "strokes": []}]}).code == "NOTHING_TO_DO"


# --------------------------------------------------------------------------- focused tools


def test_add_images_from_uploaded_files(run, mixed_pdf, images):
    elements = [
        {"type": "image", "page": 1, "x": 0.1, "y": 0.4, "w": 0.4, "h": 0.2, "asset": "a"},
        {"type": "image", "page": 3, "x": 0.5, "y": 0.5, "w": 0.3, "h": 0.3, "asset": "a", "opacity": 0.5},
        {"type": "image", "page": 3, "x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2, "asset": "b"},
    ]
    result = run.run("add-images", [mixed_pdf], {"elements": elements}, assets={"a": images["jpg"], "b": images["webp"]})
    document = open_checked(result.path)
    assert len(document[0].get_images()) == 1 and len(document[2].get_images()) == 2 and len(document[1].get_images()) == 0
    first = document[0].get_image_rects(document[0].get_images()[0][0])[0]
    assert abs(first.width - 0.4 * A4[0]) < 1 and abs(first.y0 - 0.4 * A4[1]) < 1
    document.close()
    missing = run.fails("add-images", [mixed_pdf], {"elements": [{"type": "image", "page": 1, "x": 0, "y": 0, "w": 0.2, "h": 0.2, "asset": "zzz"}]})
    assert missing.code == "INVALID_OPTIONS"


def test_add_shapes_and_freehand_drawing(run, text_pdf):
    shapes = [
        {"type": "rect", "page": 2, "x": 0.1, "y": 0.5, "w": 0.3, "h": 0.2, "stroke": "#ff0000", "strokeWidth": 4, "opacity": 0.5},
        {"type": "arrow", "page": 2, "x1": 0.2, "y1": 0.9, "x2": 0.8, "y2": 0.9, "stroke": "#0000ff", "strokeWidth": 3},
    ]
    document = open_checked(run.run("add-shapes", [text_pdf], {"elements": shapes}).path)
    drawings = document[1].get_drawings()
    rectangle = next(drawing for drawing in drawings if drawing.get("color") == (1.0, 0.0, 0.0))
    assert abs(rectangle["rect"].width - 0.3 * A4[0]) < 5 and abs(rectangle["width"] - 4) < 0.01 and abs(rectangle["stroke_opacity"] - 0.5) < 0.01
    assert not document[0].get_drawings()
    document.close()

    ink = [{"type": "ink", "page": 1, "strokes": [[[0.2, 0.5], [0.3, 0.55], [0.4, 0.5], [0.5, 0.56]]], "color": "#0a7f3f", "strokeWidth": 3}]
    drawn = open_checked(run.run("draw-on-pdf", [text_pdf], {"elements": ink}).path)
    stroke = drawn[0].get_drawings()[0]
    assert abs(stroke["rect"].x0 - 0.2 * A4[0]) < 3 and abs(stroke["rect"].x1 - 0.5 * A4[0]) < 3 and len(stroke["items"]) == 3
    drawn.close()


def test_add_signatures_places_the_signature_and_a_date(run, text_pdf, signature_png):
    elements = [
        {"type": "image", "page": 3, "x": 0.55, "y": 0.8, "w": 0.3, "h": 0.085, "dataUrl": _data_url(signature_png)},
        {"type": "text", "page": 3, "x": 0.55, "y": 0.9, "text": "2026-11-30", "fontSize": 11},
    ]
    document = open_checked(run.run("add-signatures", [text_pdf], {"elements": elements}).path)
    assert len(document[2].get_images()) == 1 and "2026-11-30" in document[2].get_text()
    assert len(document[0].get_images()) == 0
    document.close()


def test_highlight_follows_the_text_lines(run, text_pdf):
    source = pymupdf.open(str(text_pdf))
    words = source[0].get_text("words")
    body_top = min(word[1] for word in words if word[4] == "Paperloom")
    source.close()
    # A generous box dragged over the first two body lines.
    element = {"type": "highlight", "page": 1, "x": 0.1, "y": (body_top - 2) / A4[1], "w": 0.8, "h": 30 / A4[1], "color": "#00e5ff"}
    result = run.run("highlight-text", [text_pdf], {"elements": [element, {**element, "type": "underline", "page": 2}, {**element, "type": "strikeout", "page": 3}]})
    document = open_checked(result.path)
    pages = [document[index] for index in range(3)]  # keep the pages alive while their annotations are inspected
    highlight = next(pages[0].annots())
    assert highlight.type[1] == "Highlight" and len(highlight.vertices) == 8  # two lines of text, four corners each
    dragged_left, dragged_right = 0.1 * A4[0], 0.9 * A4[0]
    assert highlight.rect.x0 > dragged_left + 5 and highlight.rect.x1 < dragged_right - 15, "the mark hugs the text instead of the dragged box"
    assert tuple(round(value, 2) for value in highlight.colors["stroke"]) == (0.0, 0.9, 1.0)
    assert next(pages[1].annots()).type[1] == "Underline" and next(pages[2].annots()).type[1] == "StrikeOut"
    document.close()


def test_highlight_every_occurrence_of_a_phrase(run, text_pdf):
    result = run.run("highlight-text", [text_pdf], {"searches": [{"text": "quarterly REVENUE", "color": "#ffeb3b"}, {"text": "committee"}]})
    document = open_checked(result.path)
    assert result.stats["searchMatches"] == 6
    assert all(sum(1 for _ in page.annots()) == 2 for page in document)
    document.close()
    assert run.fails("highlight-text", [text_pdf], {"searches": [{"text": "zebra crossing"}]}).code == "NOTHING_TO_DO"
    flattened = open_checked(run.run("highlight-text", [text_pdf], {"searches": ["committee"], "flatten": True}).path)
    assert sum(1 for _ in flattened[0].annots()) == 0 and flattened[0].get_drawings()
    flattened.close()


def test_add_annotations_creates_real_pdf_annotations(run, text_pdf):
    elements = [
        {"type": "note", "page": 1, "x": 0.85, "y": 0.1, "text": "Check totals", "color": "#ff9800"},
        {"type": "comment", "page": 1, "x": 0.1, "y": 0.6, "w": 0.4, "h": 0.06, "text": "Typed comment", "fontSize": 12},
        {"type": "rect", "page": 1, "x": 0.1, "y": 0.7, "w": 0.2, "h": 0.1, "stroke": "#e53935", "strokeWidth": 2},
        {"type": "ellipse", "page": 1, "x": 0.4, "y": 0.7, "w": 0.2, "h": 0.1},
        {"type": "arrow", "page": 1, "x1": 0.1, "y1": 0.9, "x2": 0.4, "y2": 0.85},
        {"type": "ink", "page": 1, "strokes": [[[0.5, 0.9], [0.6, 0.92], [0.7, 0.88]]]},
        {"type": "highlight", "page": 1, "x": 0.1, "y": 0.14, "w": 0.6, "h": 0.03},
    ]
    result = run.run("add-annotations", [text_pdf], {"elements": elements, "author": "Reviewer One"})
    document = open_checked(result.path)
    page = document[0]
    annotations = list(page.annots())
    assert sorted(annotation.type[1] for annotation in annotations) == ["Circle", "FreeText", "Highlight", "Ink", "Line", "Square", "Text"]
    assert all(annotation.info["title"] == "Reviewer One" for annotation in annotations)
    square = next(annotation for annotation in annotations if annotation.type[1] == "Square")
    assert abs(square.rect.width - 0.2 * A4[0]) < 4 and abs(square.border["width"] - 2) < 0.01
    for annotation in annotations:
        page.delete_annot(annotation)
    assert not page.get_drawings(), "annotations stay separate from the page content"
    document.close()


# --------------------------------------------------------------------------- forms


def test_form_fields_are_described_for_the_ui(run, form_pdf, rotated_pdf):
    info = run.inspect("form-fields", form_pdf)
    fields = {field["name"]: field for field in info["fields"] if field["type"] != "radio"}
    assert set(fields) == {"full_name", "notes", "subscribe", "country", "locked"}
    assert fields["full_name"]["type"] == "text" and fields["notes"]["multiline"] and fields["locked"]["readOnly"]
    assert fields["subscribe"]["type"] == "checkbox" and fields["subscribe"]["checked"] is False
    assert [option["value"] for option in fields["country"]["options"]] == ["Norway", "Spain", "Japan"] and fields["country"]["value"] == "Norway"
    x, y, w, h = fields["full_name"]["rect"]
    assert abs(x - 180 / A4[0]) < 0.005 and abs(y - 98 / A4[1]) < 0.005 and abs(w - 240 / A4[0]) < 0.005 and abs(h - 20 / A4[1]) < 0.005
    radios = [field for field in info["fields"] if field["type"] == "radio"]
    assert {field["onState"] for field in radios} == {"basic", "pro"} and all(field["name"] == "plan" for field in radios)
    assert run.inspect("form-fields", rotated_pdf)["fields"] == []


def test_fill_form_sets_every_kind_of_field(run, form_pdf):
    values = {"full_name": "Ada Lovelace", "notes": "First line\nSecond line", "subscribe": True, "country": "Japan", "plan": "pro", "locked": "tampered"}
    result = run.run("fill-pdf-forms", [form_pdf], {"values": values})
    document = open_checked(result.path)
    widgets = {}
    radios = {}
    for widget in document[0].widgets():
        if widget.field_type == pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON:
            radios[str(widget.on_state())] = widget.field_value
        else:
            widgets[widget.field_name] = widget.field_value
    assert widgets["full_name"] == "Ada Lovelace" and widgets["notes"] == "First line\nSecond line"
    assert widgets["subscribe"] not in (False, "Off", None) and widgets["country"] == "Japan"
    assert widgets["locked"] == "fixed", "read-only fields are left alone"
    assert radios["pro"] == "pro" and radios["basic"] in ("Off", False, None)
    assert result.stats["filled"] == 6 and any("read-only" in note for note in result.notes)
    # The values must also be painted on the page, not only stored in the field dictionary.
    picture = document[0].get_pixmap(dpi=72, clip=pymupdf.Rect(180, 98, 420, 118), colorspace=pymupdf.csGRAY)
    assert min(picture.samples) < 100
    document.close()


def test_fill_form_and_flatten(run, form_pdf):
    result = run.run("fill-pdf-forms", [form_pdf], {"values": {"full_name": "Grace Hopper", "subscribe": True}, "flatten": True})
    document = open_checked(result.path)
    assert sum(1 for _ in document[0].widgets()) == 0
    assert "Grace Hopper" in document[0].get_text()
    document.close()


def test_fill_form_validation(run, form_pdf, text_pdf):
    missing = run.fails("fill-pdf-forms", [text_pdf], {"values": {"a": "b"}})
    assert missing.code == "NO_FORM_FIELDS" and "Add text" in missing.message
    assert run.fails("fill-pdf-forms", [form_pdf], {"values": {"unknown_field": "x"}}).code == "NOTHING_TO_DO"
    assert run.fails("fill-pdf-forms", [form_pdf], {}).code == "INVALID_OPTIONS"
