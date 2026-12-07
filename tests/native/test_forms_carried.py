"""Form fields stay fields when the pages of several files become one document.

A field a reader can fill in is two things in a PDF: what a page shows of it, and its entry in
the list of fields that the document keeps apart from its pages. A tool that takes pages from
several files has to write that list again for the new document. The first version of the local
engine did not: the fields were still drawn, with their values, but no reader offered them for
filling in (found in step 2b of phase 2, before any tool was released; `forms.rs` of the local
engine). These tests hold the engine to it: a form that was merged or rearranged can still be filled in.
"""

from __future__ import annotations

from pathlib import Path

import pikepdf
import pymupdf

from conftest import A4, open_checked
from test_optimize import _expanded_bytes

SIMPLE_FIELDS = {"full_name", "notes", "subscribe", "country", "locked"}


def _listed_fields(path: Path) -> list[str]:
    """The names in the document's own list of fields."""
    with pikepdf.open(path) as pdf:
        form = pdf.Root.get("/AcroForm")
        return [] if form is None else [str(field.get("/T", "")) for field in form.get("/Fields", [])]


def _shown_fields(document: pymupdf.Document) -> list[tuple[str, str]]:
    """Name and value of every field a page shows, radio buttons left out (a group shares one name)."""
    return [(widget.field_name, str(widget.field_value)) for page in document for widget in page.widgets() if widget.field_type != pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON]


def _filled_copy(form_pdf: Path, target: Path, full_name: str) -> Path:
    document = pymupdf.open(str(form_pdf))
    for widget in document[0].widgets():
        if widget.field_name == "full_name":
            widget.field_value = full_name
            widget.update()
    document.save(str(target))
    document.close()
    return target


def test_merge_keeps_a_form_fillable(run, text_pdf, form_pdf, tmp_path):
    result = run.run("merge-pdf", [text_pdf, form_pdf])
    assert SIMPLE_FIELDS <= set(_listed_fields(result.path))
    document = open_checked(result.path)
    assert document.page_count == 4 and document.is_form_pdf
    assert SIMPLE_FIELDS == {name for name, _ in _shown_fields(document)}
    assert ("country", "Norway") in _shown_fields(document) and ("locked", "fixed") in _shown_fields(document)

    # The field can still be filled in, and keeps what is typed.
    for widget in document[3].widgets():
        if widget.field_name == "full_name":
            widget.field_value = "Ada Lovelace"
            widget.update()
    filled = tmp_path / "filled.pdf"
    document.save(str(filled))
    document.close()
    reopened = pymupdf.open(str(filled))
    assert ("full_name", "Ada Lovelace") in _shown_fields(reopened)
    reopened.close()


def test_merging_two_filled_copies_of_a_form_keeps_both_answers(run, form_pdf, tmp_path):
    first = _filled_copy(form_pdf, tmp_path / "anna.pdf", "Anna")
    second = _filled_copy(form_pdf, tmp_path / "ben.pdf", "Ben")
    result = run.run("merge-pdf", [first, second])
    document = open_checked(result.path)
    assert document.is_form_pdf
    shown = _shown_fields(document)
    document.close()
    # Ten fields, each with a name of its own, and each copy with its own answer.
    assert len(shown) == 2 * len(SIMPLE_FIELDS)
    assert len({name for name, _ in shown}) == len(shown)
    assert [value for name, value in shown if name.startswith("full_name")] == ["Anna", "Ben"]
    listed = _listed_fields(result.path)
    assert len(listed) == len(set(listed)) and SIMPLE_FIELDS <= set(listed)


def test_organize_from_two_files_lists_the_fields_of_the_pages_that_stay(run, text_pdf, tmp_path):
    # A form of two pages with one field each.
    source = tmp_path / "two-page-form.pdf"
    document = pymupdf.open()
    for number, (name, value) in enumerate([("stays", "kept-answer"), ("goes", "left-behind-answer")], start=1):
        page = document.new_page(width=A4[0], height=A4[1])
        page.insert_text((72, 90), f"Form page {number}", fontsize=18)
        widget = pymupdf.Widget()
        widget.field_type = pymupdf.PDF_WIDGET_TYPE_TEXT
        widget.field_name = name
        widget.field_value = value
        widget.rect = pymupdf.Rect(72, 120, 320, 142)
        page.add_widget(widget)
    document.save(str(source))
    document.close()

    plan = [{"source": 0, "page": 1}, {"source": 1, "page": 1}, {"source": 0, "page": 3}]
    result = run.run("organize-pdf", [text_pdf, source], {"pages": plan})
    document = open_checked(result.path)
    assert document.page_count == 3 and document.is_form_pdf
    assert _shown_fields(document) == [("stays", "kept-answer")]
    assert "Form page 1" in document[1].get_text()
    document.close()
    assert _listed_fields(result.path) == ["stays"]
    # Nothing of the page that was left out is in the file - not its text, not its field.
    everything = _expanded_bytes(result.path)
    assert b"left-behind-answer" not in everything and b"Form page 2" not in everything
